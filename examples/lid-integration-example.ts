/**
 * Exemplo de Integração do Sistema de Tratamento de LID
 * 
 * Este exemplo demonstra como integrar o novo sistema de tratamento de LID
 * em um listener de mensagens do WhatsApp usando Baileys.
 */

import { WASocket, BaileysEventMap } from '@itsukichan/baileys';
import LidHandlerService from '../src/services/LidHandlerService';
import ContactMappingService from '../src/services/ContactMappingService';
import WebhookEnrichmentMiddleware from '../src/middleware/webhookEnrichment';
import { logger } from '../src/utils/logger';

/**
 * Exemplo de listener de mensagens com tratamento de LID aprimorado
 */
export class LidIntegratedMessageListener {
  private instanceId: number;
  private socket: WASocket;

  constructor(instanceId: number, socket: WASocket) {
    this.instanceId = instanceId;
    this.socket = socket;
    this.setupEventListeners();
  }

  private setupEventListeners(): void {
    // Listener para mensagens recebidas
    this.socket.ev.on('messages.upsert', async (messageUpdate) => {
      await this.handleMessagesUpsert(messageUpdate);
    });

    // Listener para atualizações de contatos
    this.socket.ev.on('contacts.upsert', async (contacts) => {
      await this.handleContactsUpsert(contacts);
    });

    // Listener para atualizações de mensagens
    this.socket.ev.on('messages.update', async (messageUpdates) => {
      await this.handleMessagesUpdate(messageUpdates);
    });
  }

  /**
   * Processa mensagens recebidas com tratamento de LID
   */
  private async handleMessagesUpsert(messageUpdate: BaileysEventMap['messages.upsert']): Promise<void> {
    try {
      logger.info(`[LidExample] Processando ${messageUpdate.messages.length} mensagens`);

      // Usar o middleware para enriquecer o payload
      const enrichedPayload = await WebhookEnrichmentMiddleware.enrichWebhookPayload(
        this.instanceId,
        'messages.upsert',
        { messages: messageUpdate.messages }
      );

      // Processar cada mensagem enriquecida
      for (const message of enrichedPayload.messages) {
        await this.processEnrichedMessage(message);
      }

      // Log de estatísticas
      if (enrichedPayload.lidInfo) {
        logger.info(`[LidExample] Estatísticas LID:`, enrichedPayload.lidInfo);
      }

    } catch (error) {
      logger.error('[LidExample] Erro ao processar messages.upsert:', error);
    }
  }

  /**
   * Processa uma mensagem individual enriquecida
   */
  private async processEnrichedMessage(message: any): Promise<void> {
    const { key, contactInfo, lidInfo } = message;
    
    logger.info(`[LidExample] Processando mensagem:`, {
      originalRemoteJid: key.remoteJid,
      normalizedJid: key.normalizedJid,
      lid: key.lid,
      senderPn: key.senderPn,
      isLidFormat: lidInfo?.isLidFormat,
      contactName: contactInfo?.displayName
    });

    // Exemplo: Responder à mensagem usando o ID preferido
    if (message.message?.conversation) {
      await this.sendResponse(contactInfo.preferredId, `Recebido: ${message.message.conversation}`);
    }

    // Exemplo: Verificar se é o mesmo contato de uma conversa anterior
    const previousContactId = '5511999999999@s.whatsapp.net'; // Exemplo
    const isSameContact = await LidHandlerService.areFromSameContact(
      this.instanceId,
      key.remoteJid,
      previousContactId
    );

    if (isSameContact) {
      logger.info(`[LidExample] Mensagem do mesmo contato da conversa anterior`);
    }
  }

  /**
   * Processa atualizações de contatos
   */
  private async handleContactsUpsert(contacts: any[]): Promise<void> {
    try {
      logger.info(`[LidExample] Processando ${contacts.length} contatos`);

      // Processar via ContactMappingService (já integrado com LidHandlerService)
      await ContactMappingService.processContactsUpsert(this.instanceId, contacts);

      // Enriquecer cada contato individualmente para demonstração
      for (const contact of contacts) {
        if (contact.id) {
          const enrichedContact = await ContactMappingService.enrichContact(this.instanceId, contact.id);
          
          logger.debug(`[LidExample] Contato enriquecido:`, {
            originalId: enrichedContact.originalId,
            normalizedJid: enrichedContact.normalizedJid,
            lid: enrichedContact.lid,
            senderPn: enrichedContact.senderPn,
            displayName: enrichedContact.name || enrichedContact.notify,
            isMapped: enrichedContact.isMapped
          });
        }
      }

    } catch (error) {
      logger.error('[LidExample] Erro ao processar contacts.upsert:', error);
    }
  }

  /**
   * Processa atualizações de mensagens
   */
  private async handleMessagesUpdate(messageUpdates: any[]): Promise<void> {
    try {
      logger.info(`[LidExample] Processando ${messageUpdates.length} atualizações de mensagem`);

      // Usar o middleware para enriquecer
      const enrichedPayload = await WebhookEnrichmentMiddleware.enrichWebhookPayload(
        this.instanceId,
        'messages.update',
        messageUpdates
      );

      // Processar atualizações diretamente do array original
      for (const update of messageUpdates) {
        if (update.key?.remoteJid) {
          // Processar usando LidHandlerService
          const lidInfo = await LidHandlerService.processRemoteJid(this.instanceId, update.key.remoteJid);
          
          logger.debug(`[LidExample] Atualização de mensagem:`, {
            messageId: update.key.id,
            originalRemoteJid: lidInfo.originalRemoteJid,
            normalizedJid: lidInfo.normalizedJid,
            lid: lidInfo.lid,
            status: update.update?.status
          });
        }
      }

      // Log de estatísticas do payload enriquecido
      if (enrichedPayload.lidInfo) {
        logger.info(`[LidExample] Estatísticas LID para updates:`, enrichedPayload.lidInfo);
      }

    } catch (error) {
      logger.error('[LidExample] Erro ao processar messages.update:', error);
    }
  }

  /**
   * Envia resposta usando o sistema de LID
   */
  private async sendResponse(contactId: string, text: string): Promise<void> {
    try {
      // Processar o contactId para garantir formato correto
      const lidInfo = await LidHandlerService.processRemoteJid(this.instanceId, contactId);
      
      // Usar o JID normalizado para envio
      const targetJid = lidInfo.normalizedJid;
      
      await this.socket.sendMessage(targetJid, { text });
      
      logger.info(`[LidExample] Resposta enviada:`, {
        originalContactId: contactId,
        targetJid: targetJid,
        lid: lidInfo.lid,
        message: text
      });

    } catch (error) {
      logger.error(`[LidExample] Erro ao enviar resposta para ${contactId}:`, error);
    }
  }

  /**
   * Exemplo de busca de contato por número de telefone
   */
  async findContactByPhone(phoneNumber: string): Promise<any> {
    try {
      // Usar ContactMappingService para verificar e mapear
      const result = await ContactMappingService.checkAndMapPhoneNumber(this.instanceId, phoneNumber);
      
      if (result.exists) {
        // Enriquecer com informações de LID
        const enrichedContact = await ContactMappingService.enrichContact(
          this.instanceId, 
          result.jid || result.lid || `${phoneNumber}@s.whatsapp.net`
        );
        
        logger.info(`[LidExample] Contato encontrado:`, {
          phone: phoneNumber,
          jid: result.jid,
          lid: result.lid,
          normalizedJid: enrichedContact.normalizedJid,
          displayName: enrichedContact.name || enrichedContact.notify
        });
        
        return enrichedContact;
      } else {
        logger.warn(`[LidExample] Contato não encontrado para o número: ${phoneNumber}`);
        return null;
      }

    } catch (error) {
      logger.error(`[LidExample] Erro ao buscar contato ${phoneNumber}:`, error);
      return null;
    }
  }

  /**
   * Exemplo de verificação de status de contato
   */
  async checkContactStatus(contactId: string): Promise<void> {
    try {
      // Processar o contactId
      const lidInfo = await LidHandlerService.processRemoteJid(this.instanceId, contactId);
      
      // Enriquecer contato
      const enrichedContact = await ContactMappingService.enrichContact(this.instanceId, contactId);
      
      // Obter estatísticas do cache
      const cacheStats = LidHandlerService.getCacheStats();
      
      logger.info(`[LidExample] Status do contato:`, {
        contactId,
        lidInfo,
        enrichedContact: {
          isMapped: enrichedContact.isMapped,
          preferredId: enrichedContact.preferredId,
          displayName: enrichedContact.name || enrichedContact.notify
        },
        cacheStats
      });

    } catch (error) {
      logger.error(`[LidExample] Erro ao verificar status do contato ${contactId}:`, error);
    }
  }

  /**
   * Exemplo de limpeza e manutenção
   */
  async performMaintenance(): Promise<void> {
    try {
      logger.info('[LidExample] Iniciando manutenção do sistema LID');
      
      // Limpar cache expirado
      LidHandlerService.cleanExpiredCache();
      
      // Obter estatísticas
      const cacheStats = LidHandlerService.getCacheStats();
      const mappingStats = await WebhookEnrichmentMiddleware.getMappingStats(this.instanceId);
      
      logger.info('[LidExample] Estatísticas de manutenção:', {
        cache: cacheStats,
        mappings: mappingStats
      });
      
      // Exemplo de refresh de mapeamento específico
      const testJid = '5511999999999@s.whatsapp.net';
      const refreshedLid = await LidHandlerService.refreshLidMapping(this.instanceId, testJid);
      
      if (refreshedLid) {
        logger.info(`[LidExample] Mapeamento atualizado: ${testJid} -> ${refreshedLid}`);
      }

    } catch (error) {
      logger.error('[LidExample] Erro durante manutenção:', error);
    }
  }
}

/**
 * Exemplo de uso da classe
 */
export function setupLidIntegratedListener(instanceId: number, socket: WASocket): LidIntegratedMessageListener {
  const listener = new LidIntegratedMessageListener(instanceId, socket);
  
  // Configurar manutenção periódica (a cada 30 minutos)
  setInterval(async () => {
    await listener.performMaintenance();
  }, 30 * 60 * 1000);
  
  logger.info(`[LidExample] Listener integrado configurado para instância ${instanceId}`);
  
  return listener;
}

/**
 * Exemplo de teste das funcionalidades
 */
export async function testLidFunctionalities(instanceId: number): Promise<void> {
  try {
    logger.info('[LidExample] Iniciando testes das funcionalidades LID');
    
    // Teste 1: Processar diferentes tipos de remoteJid
    const testIds = [
      '5511999999999@s.whatsapp.net',
      '5511999999999@lid',
      '5511888888888@s.whatsapp.net'
    ];
    
    for (const testId of testIds) {
      const result = await LidHandlerService.processRemoteJid(instanceId, testId);
      logger.info(`[LidExample] Teste processRemoteJid - ${testId}:`, result);
    }
    
    // Teste 2: Comparar contatos
    const sameContact = await LidHandlerService.areFromSameContact(
      instanceId,
      '5511999999999@s.whatsapp.net',
      '5511999999999@lid'
    );
    logger.info(`[LidExample] Teste areFromSameContact:`, sameContact);
    
    // Teste 3: Enriquecer contato
    const enriched = await ContactMappingService.enrichContact(instanceId, '5511999999999@lid');
    logger.info(`[LidExample] Teste enrichContact:`, enriched);
    
    // Teste 4: Normalizar mensagem
    const testMessage = {
      key: {
        remoteJid: '5511999999999@lid',
        id: 'test_message_id'
      },
      message: {
        conversation: 'Mensagem de teste'
      }
    };
    
    const normalized = await LidHandlerService.normalizeMessageData(instanceId, testMessage);
    logger.info(`[LidExample] Teste normalizeMessageData:`, normalized);
    
    logger.info('[LidExample] Testes concluídos com sucesso');
    
  } catch (error) {
    logger.error('[LidExample] Erro durante testes:', error);
  }
}