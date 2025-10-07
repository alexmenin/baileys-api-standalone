import { logger } from '../utils/logger';
import { getWbot } from '../wbot';
import { isJidUser, jidNormalizedUser } from '@itsukichan/baileys';
import ContactMappingService from './ContactMappingService';

/**
 * Serviço especializado para tratamento de LID (Linked Device)
 * Baseado nas melhores práticas da Evolution API
 */
class LidHandlerService {
  private static lidCache = new Map<string, { lid: string; timestamp: number }>();
  private static readonly CACHE_TTL = 5 * 60 * 1000; // 5 minutos
  private static readonly MAX_RETRIES = 3;
  private static readonly RETRY_DELAY = 1000; // 1 segundo
  private static processingSet = new Set<string>(); // Guarda contra recursão

  /**
   * Processa remoteJid que pode ser LID ou JID tradicional
   * Retorna informações normalizadas para uso consistente
   */
  static async processRemoteJid(instanceId: number, remoteJid: string): Promise<{
    originalRemoteJid: string;
    normalizedJid: string;
    lid?: string;
    isLidFormat: boolean;
    senderPn?: string; // Número do remetente (similar ao Evolution API)
  }> {
    const processingKey = `${instanceId}:${remoteJid}`;
    
    // Guarda contra recursão
    if (this.processingSet.has(processingKey)) {
      logger.warn(`[LidHandler] Recursão detectada para ${remoteJid}, retornando dados básicos`);
      return {
        originalRemoteJid: remoteJid,
        normalizedJid: isJidUser(remoteJid) ? jidNormalizedUser(remoteJid) : remoteJid,
        isLidFormat: remoteJid.endsWith('@lid'),
        senderPn: this.extractPhoneFromJid(remoteJid)
      };
    }

    this.processingSet.add(processingKey);
    
    try {
      const isLidFormat = remoteJid.endsWith('@lid');
      
      logger.debug(`[LidHandler] Processando remoteJid: ${remoteJid}, isLid: ${isLidFormat}`);

      if (isLidFormat) {
        // RemoteJid é um LID - precisamos encontrar o JID correspondente
        const mappedContact = await ContactMappingService.enrichContact(instanceId, remoteJid);
        
        return {
          originalRemoteJid: remoteJid,
          normalizedJid: mappedContact.jid || remoteJid,
          lid: remoteJid,
          isLidFormat: true,
          senderPn: this.extractPhoneFromJid(mappedContact.jid || remoteJid)
        };
      } else {
        // RemoteJid é um JID tradicional - verificar se tem LID associado
        const normalizedJid = jidNormalizedUser(remoteJid);
        const lid = await this.findLidForJid(instanceId, normalizedJid);
        
        return {
          originalRemoteJid: remoteJid,
          normalizedJid,
          lid,
          isLidFormat: false,
          senderPn: this.extractPhoneFromJid(normalizedJid)
        };
      }
    } catch (error) {
      logger.error(`[LidHandler] Erro ao processar remoteJid ${remoteJid}:`, error);
      
      // Fallback seguro
      return {
        originalRemoteJid: remoteJid,
        normalizedJid: isJidUser(remoteJid) ? jidNormalizedUser(remoteJid) : remoteJid,
        isLidFormat: remoteJid.endsWith('@lid'),
        senderPn: this.extractPhoneFromJid(remoteJid)
      };
    } finally {
      this.processingSet.delete(processingKey);
    }
  }

  /**
   * Busca LID para um JID específico com cache e retry
   */
  private static async findLidForJid(instanceId: number, jid: string): Promise<string | undefined> {
    const cacheKey = `${instanceId}:${jid}`;
    
    // Verificar cache primeiro
    const cached = this.lidCache.get(cacheKey);
    if (cached && (Date.now() - cached.timestamp) < this.CACHE_TTL) {
      logger.debug(`[LidHandler] LID encontrado no cache: ${jid} -> ${cached.lid}`);
      return cached.lid;
    }

    // Buscar diretamente no banco de dados para evitar recursão
    try {
      const { ContactMapping } = await import('../models');
      const existingMapping = await ContactMapping.findOne({
        where: {
          instanceId: 0, // Mapeamentos sempre globais
          jid: jid,
          isActive: true
        }
      });
      
      if (existingMapping && existingMapping.lid) {
        // Armazenar no cache
        this.lidCache.set(cacheKey, { lid: existingMapping.lid, timestamp: Date.now() });
        logger.debug(`[LidHandler] LID encontrado no banco: ${jid} -> ${existingMapping.lid}`);
        return existingMapping.lid;
      }
    } catch (error) {
      logger.warn(`[LidHandler] Erro ao buscar LID no banco para ${jid}:`, error);
    }

    return undefined;
  }

  /**
   * Extrai número de telefone de um JID
   */
  private static extractPhoneFromJid(jid: string): string | undefined {
    if (!jid) return undefined;
    
    try {
      // Remove sufixos como @s.whatsapp.net, @lid, etc.
      const phone = jid.split('@')[0];
      
      // Validar se é um número válido (apenas dígitos)
      if (/^\d+$/.test(phone) && phone.length >= 10) {
        return phone;
      }
      
      return undefined;
    } catch (error) {
      logger.debug(`[LidHandler] Erro ao extrair phone de ${jid}:`, error);
      return undefined;
    }
  }

  /**
   * Normaliza dados de mensagem para incluir informações de LID
   * Similar ao tratamento da Evolution API
   */
  static async normalizeMessageData(instanceId: number, messageData: any): Promise<any> {
    try {
      if (!messageData?.key?.remoteJid) {
        return messageData;
      }

      const lidInfo = await this.processRemoteJid(instanceId, messageData.key.remoteJid);
      
      // Enriquecer dados da mensagem com informações de LID
      const enrichedMessage = {
        ...messageData,
        key: {
          ...messageData.key,
          // Manter remoteJid original para compatibilidade
          remoteJid: messageData.key.remoteJid,
          // Adicionar campos normalizados
          normalizedJid: lidInfo.normalizedJid,
          lid: lidInfo.lid,
          senderPn: lidInfo.senderPn
        },
        // Informações adicionais para processamento
        lidInfo: {
          isLidFormat: lidInfo.isLidFormat,
          originalRemoteJid: lidInfo.originalRemoteJid,
          normalizedJid: lidInfo.normalizedJid,
          lid: lidInfo.lid,
          senderPn: lidInfo.senderPn
        }
      };

      logger.debug(`[LidHandler] Mensagem normalizada:`, {
        original: messageData.key.remoteJid,
        normalized: lidInfo.normalizedJid,
        lid: lidInfo.lid,
        isLid: lidInfo.isLidFormat
      });

      return enrichedMessage;
    } catch (error) {
      logger.error(`[LidHandler] Erro ao normalizar dados da mensagem:`, error);
      return messageData; // Retorna dados originais em caso de erro
    }
  }

  /**
   * Verifica se dois IDs (JID/LID) se referem ao mesmo contato
   * Baseado na lógica da Evolution API
   */
  static async areFromSameContact(
    instanceId: number,
    id1: string,
    id2: string
  ): Promise<boolean> {
    try {
      if (id1 === id2) return true;

      const info1 = await this.processRemoteJid(instanceId, id1);
      const info2 = await this.processRemoteJid(instanceId, id2);

      // Comparar JIDs normalizados
      if (info1.normalizedJid === info2.normalizedJid) {
        return true;
      }

      // Comparar LIDs se disponíveis
      if (info1.lid && info2.lid && info1.lid === info2.lid) {
        return true;
      }

      // Comparar números de telefone
      if (info1.senderPn && info2.senderPn && info1.senderPn === info2.senderPn) {
        return true;
      }

      return false;
    } catch (error) {
      logger.error(`[LidHandler] Erro ao comparar contatos ${id1} e ${id2}:`, error);
      return false;
    }
  }

  /**
   * Limpa cache de LID expirado
   */
  static cleanExpiredCache(): void {
    const now = Date.now();
    let cleaned = 0;

    for (const [key, value] of this.lidCache.entries()) {
      if ((now - value.timestamp) > this.CACHE_TTL) {
        this.lidCache.delete(key);
        cleaned++;
      }
    }

    if (cleaned > 0) {
      logger.debug(`[LidHandler] Cache limpo: ${cleaned} entradas removidas`);
    }
  }

  /**
   * Obtém estatísticas do cache
   */
  static getCacheStats(): {
    size: number;
    expired: number;
    active: number;
  } {
    const now = Date.now();
    let expired = 0;
    let active = 0;

    for (const [, value] of this.lidCache.entries()) {
      if ((now - value.timestamp) > this.CACHE_TTL) {
        expired++;
      } else {
        active++;
      }
    }

    return {
      size: this.lidCache.size,
      expired,
      active
    };
  }

  /**
   * Força atualização de LID para um JID específico
   */
  static async refreshLidMapping(instanceId: number, jid: string): Promise<string | undefined> {
    const cacheKey = `${instanceId}:${jid}`;
    
    // Remove do cache para forçar nova busca
    this.lidCache.delete(cacheKey);
    
    return await this.findLidForJid(instanceId, jid);
  }

  /**
   * Utilitário para delay
   */
  private static delay(ms: number): Promise<void> {
    return new Promise(resolve => setTimeout(resolve, ms));
  }
}

// Configurar limpeza automática do cache a cada 10 minutos
setInterval(() => {
  LidHandlerService.cleanExpiredCache();
}, 10 * 60 * 1000);

export default LidHandlerService;
export { LidHandlerService };