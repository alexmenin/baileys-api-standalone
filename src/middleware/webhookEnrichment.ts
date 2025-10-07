import ContactMappingService, { EnrichedContact } from '../services/ContactMappingService';
import LidHandlerService from '../services/LidHandlerService';
import { logger } from '../utils/logger';

/**
 * Extrai o número de telefone de um JID
 * @param jid - JID no formato 5511999999999@s.whatsapp.net ou similar
 * @returns Número de telefone sem o domínio
 */
function extractPhoneFromJid(jid: string): string | undefined {
  if (!jid) return undefined;
  
  // Remove @s.whatsapp.net, @lid, @g.us, etc.
  const phone = jid.split('@')[0];
  
  // Verifica se é um número válido (apenas dígitos)
  if (/^\d+$/.test(phone)) {
    return phone;
  }
  
  return undefined;
}

/**
 * Valida se o phone extraído corresponde ao remoteJid original
 * @param extractedPhone - Número extraído do JID
 * @param originalRemoteJid - RemoteJid original da mensagem
 * @returns true se são consistentes, false caso contrário
 */
function validatePhoneConsistency(extractedPhone: string | undefined, originalRemoteJid: string): boolean {
  if (!extractedPhone || !originalRemoteJid) {
    return false;
  }
  
  // Extrair phone do remoteJid original para comparação
  const originalPhone = extractPhoneFromJid(originalRemoteJid);
  
  if (!originalPhone) {
    logger.warn(`[WebhookEnrichment] RemoteJid não contém número válido: ${originalRemoteJid}`);
    return false;
  }
  
  // Verificar se os números são idênticos
  const isConsistent = extractedPhone === originalPhone;
  
  if (!isConsistent) {
    logger.error(`[WebhookEnrichment] INCONSISTÊNCIA DETECTADA - Phone extraído: ${extractedPhone}, Phone do remoteJid: ${originalPhone}, RemoteJid: ${originalRemoteJid}`);
  }
  
  return isConsistent;
}

interface WebhookPayload {
  [key: string]: any;
}

interface EnrichedWebhookPayload extends WebhookPayload {
  enrichedContacts?: { [key: string]: EnrichedContact };
  mappingInfo?: {
    hasMapping: boolean;
    preferredContactId?: string;
    originalContactId?: string;
    totalContacts?: number;
    newMappings?: number;
  };
  // Novos campos para tratamento de LID baseado na Evolution API
  lidInfo?: {
    processedMessages: number;
    lidMappings: number;
    normalizedContacts: number;
  };
}

/**
 * Middleware para enriquecer webhooks com informações de mapeamento JID/LID
 */
class WebhookEnrichmentMiddleware {
  /**
   * Enriquece payload de webhook com informações de mapeamento
   */
  static async enrichWebhookPayload(
    instanceId: number,
    eventType: string,
    payload: WebhookPayload
  ): Promise<EnrichedWebhookPayload> {
    try {
      const enrichedPayload: EnrichedWebhookPayload = { ...payload };
      
      let result: EnrichedWebhookPayload;
      
      switch (eventType) {
        case 'messages.upsert':
          result = await this.enrichMessagesUpsert(instanceId, enrichedPayload);
          break;
        
        case 'contacts.upsert':
          result = await this.enrichContactsUpsert(instanceId, enrichedPayload);
          break;
        
        case 'messages.update':
          result = await this.enrichMessagesUpdate(instanceId, enrichedPayload);
          break;
        
        case 'presence.update':
        case 'groups.update':
        case 'groups.upsert':
        case 'group-participants.update':
        case 'call':
        case 'chats.update':
        case 'blocklist.update':
          result = await this.enrichGenericEvent(instanceId, enrichedPayload);
          break;
        
        default:
          result = enrichedPayload;
      }
      
      // Adicionar phone na raiz do payload se houver contato mapeado
      const rootPhone = this.extractRootPhone(result);
      if (rootPhone) {
        result.phone = rootPhone;
      }
      
      return result;
    } catch (error) {
      logger.error(`[WebhookEnrichment] Erro ao enriquecer webhook ${eventType}:`, error);
      return payload;
    }
  }

  /**
   * Enriquece evento messages.upsert
   * Inclui automaticamente LID quando disponível
   * Entende que remoteJid pode ser tanto @s.whatsapp.net quanto @lid
   * Integrado com LidHandlerService para melhor tratamento
   */
  private static async enrichMessagesUpsert(
    instanceId: number,
    payload: EnrichedWebhookPayload
  ): Promise<EnrichedWebhookPayload> {
    if (!payload.messages || !Array.isArray(payload.messages)) {
      return payload;
    }

    const enrichedContacts: { [key: string]: EnrichedContact } = {};
    let processedMessages = 0;
    let lidMappings = 0;
    let normalizedContacts = 0;
    
    for (let i = 0; i < payload.messages.length; i++) {
      const message = payload.messages[i];
      
      if (message.key && message.key.remoteJid) {
        const contactId = message.key.remoteJid;
        
        // Usar LidHandlerService para normalizar dados da mensagem
        const normalizedMessage = await LidHandlerService.normalizeMessageData(instanceId, message);
        payload.messages[i] = normalizedMessage;
        
        // Enriquecer informações do contato (já integrado com LidHandlerService)
        const enrichedContact = await ContactMappingService.enrichContact(instanceId, contactId);
        enrichedContacts[contactId] = enrichedContact;
        
        // Usar informações do LidHandlerService
        const lidInfo = enrichedContact.lidInfo;
        
        if (lidInfo) {
          // Adiciona informações de mapeamento na estrutura da mensagem
          payload.messages[i].key = {
            ...message.key,
            remoteJid: message.key.remoteJid, // Manter o remoteJid original
            normalizedJid: lidInfo.normalizedJid,
            lid: lidInfo.lid,
            senderPn: lidInfo.senderPn // Campo similar ao Evolution API
          };
          
          // Validar consistência entre phone extraído e remoteJid original
          const isConsistent = validatePhoneConsistency(lidInfo.senderPn, message.key.remoteJid);
          
          // Log de validação para debug
          logger.debug(`[WebhookEnrichment] Validação LID - RemoteJid: ${message.key.remoteJid}, Normalized: ${lidInfo.normalizedJid}, SenderPn: ${lidInfo.senderPn}, IsLid: ${lidInfo.isLidFormat}`);
          
          // Informações adicionais do contato
          payload.messages[i].contactInfo = {
            jid: lidInfo.normalizedJid,
            lid: lidInfo.lid,
            phone: lidInfo.senderPn,
            name: enrichedContact.name,
            notify: enrichedContact.notify,
            verifiedName: enrichedContact.verifiedName,
            displayName: enrichedContact.name || enrichedContact.notify || enrichedContact.verifiedName || contactId,
            preferredId: enrichedContact.preferredId,
            phoneValidation: {
             isConsistent: isConsistent,
             originalRemoteJid: message.key.remoteJid,
             extractedPhone: lidInfo.senderPn
           },
           // Informações do LidHandlerService
           lidInfo: lidInfo
         };
         
         // Adicionar phone diretamente no nível da mensagem APENAS se for consistente
         if (lidInfo.senderPn && isConsistent) {
           payload.messages[i].phone = lidInfo.senderPn;
         } else if (lidInfo.senderPn && !isConsistent) {
           // Se inconsistente, usar sempre o remoteJid original como fonte da verdade
           const originalPhone = extractPhoneFromJid(message.key.remoteJid);
           if (originalPhone) {
             payload.messages[i].phone = originalPhone;
             logger.info(`[WebhookEnrichment] Phone corrigido de ${lidInfo.senderPn} para ${originalPhone} baseado no remoteJid original`);
           }
         }
         
         // Contadores para estatísticas
         processedMessages++;
         if (lidInfo.lid) lidMappings++;
         if (lidInfo.normalizedJid !== lidInfo.originalRemoteJid) normalizedContacts++;
       }
     }
   }
   
   payload.enrichedContacts = enrichedContacts;
   payload.mappingInfo = {
     hasMapping: Object.values(enrichedContacts).some(contact => contact.isMapped),
     preferredContactId: Object.keys(enrichedContacts)[0] || undefined,
     originalContactId: Object.keys(enrichedContacts)[0] || undefined
   };
   
   // Adicionar informações de LID
   payload.lidInfo = {
     processedMessages,
     lidMappings,
     normalizedContacts
   };
   
   return payload;
 }


  /**
   * Enriquece evento contacts.upsert
   * O contacts.upsert já vem com pré-mapeamento dos contatos salvos
   * Inclui automaticamente LID quando disponível
   */
  private static async enrichContactsUpsert(
    instanceId: number,
    payload: EnrichedWebhookPayload
  ): Promise<EnrichedWebhookPayload> {
    if (!Array.isArray(payload)) {
      return payload;
    }

    const enrichedContacts: { [key: string]: EnrichedContact } = {};
    
    for (let i = 0; i < payload.length; i++) {
      const contact = payload[i];
      
      if (contact.id) {
        const enrichedContact = await ContactMappingService.enrichContact(instanceId, contact.id);
        enrichedContacts[contact.id] = enrichedContact;
        
        // O contacts.upsert já vem com jid e lid quando há mapeamento
        // Enriquecer com informações adicionais
        const contactJid = contact.jid || enrichedContact.jid || (contact.id.includes('@s.whatsapp.net') ? contact.id : undefined);
        const contactLid = contact.lid || enrichedContact.lid || (contact.id.endsWith('@lid') ? contact.id : undefined);
        const phone = extractPhoneFromJid(contactJid || contact.id);
        
        payload[i] = {
          ...contact,
          id: contact.id, // Manter ID original
          jid: contactJid,
          lid: contactLid,
          phone: phone,
          contactInfo: {
            jid: contactJid,
            lid: contactLid,
            phone: phone,
            name: contact.name || enrichedContact.name,
            notify: contact.notify || enrichedContact.notify,
            verifiedName: contact.verifiedName || enrichedContact.verifiedName,
            displayName: contact.name || enrichedContact.name || contact.notify || enrichedContact.notify || contact.verifiedName || enrichedContact.verifiedName || contact.id,
            preferredId: enrichedContact.preferredId
          }
        };
      }
    }
    
    // Retornar payload enriquecido mantendo estrutura original
    return {
      ...payload,
      enrichedContacts,
      mappingInfo: {
        hasMapping: Object.values(enrichedContacts).some(contact => contact.isMapped),
        totalContacts: Object.keys(enrichedContacts).length,
        newMappings: Object.values(enrichedContacts).filter(contact => contact.isMapped).length
      }
    };
  }

  /**
   * Enriquece evento messages.update
   */
  private static async enrichMessagesUpdate(
    instanceId: number,
    payload: EnrichedWebhookPayload
  ): Promise<EnrichedWebhookPayload> {
    if (!Array.isArray(payload)) {
      return payload;
    }

    const enrichedContacts: { [key: string]: EnrichedContact } = {};
    
    for (let i = 0; i < payload.length; i++) {
      const messageUpdate = payload[i];
      
      if (messageUpdate.key && messageUpdate.key.remoteJid) {
        const contactId = messageUpdate.key.remoteJid;
        
        const enrichedContact = await ContactMappingService.enrichContact(instanceId, contactId);
        enrichedContacts[contactId] = enrichedContact;
        
        // Extrair número de telefone
        const phone = extractPhoneFromJid(enrichedContact.jid || contactId);
        
        // Adicionar informações de mapeamento
        payload[i].contactMapping = {
          originalId: enrichedContact.originalId,
          jid: enrichedContact.jid,
          lid: enrichedContact.lid,
          phone: phone,
          preferredId: enrichedContact.preferredId,
          isMapped: enrichedContact.isMapped
        };
        
        // Adicionar phone diretamente no nível da atualização para compatibilidade
        if (phone) {
          payload[i].phone = phone;
        }
      }
    }
    
    const enrichedPayload = {
      updates: payload,
      enrichedContacts,
      mappingInfo: {
        hasMapping: Object.values(enrichedContacts).some(contact => contact.isMapped),
        totalContacts: Object.keys(enrichedContacts).length
      }
    };
    
    return enrichedPayload;
  }

  /**
   * Extrai IDs de contato de um payload genérico
   */
  private static extractContactIds(payload: any): string[] {
    const contactIds: string[] = [];
    
    if (Array.isArray(payload)) {
      for (const item of payload) {
        if (item.key && item.key.remoteJid) {
          contactIds.push(item.key.remoteJid);
        } else if (item.id) {
          contactIds.push(item.id);
        }
      }
    } else if (payload.messages && Array.isArray(payload.messages)) {
      for (const message of payload.messages) {
        if (message.key && message.key.remoteJid) {
          contactIds.push(message.key.remoteJid);
        }
      }
    }
    
    return [...new Set(contactIds)]; // Remove duplicatas
  }

  /**
   * Enriquece eventos genéricos com campo phone
   */
  private static async enrichGenericEvent(
    instanceId: number,
    payload: EnrichedWebhookPayload
  ): Promise<EnrichedWebhookPayload> {
    try {
      // Função recursiva para adicionar phone em objetos que contêm JIDs
      const addPhoneToObject = (obj: any): any => {
        if (!obj || typeof obj !== 'object') return obj;
        
        if (Array.isArray(obj)) {
          return obj.map(item => addPhoneToObject(item));
        }
        
        const result = { ...obj };
        
        // Adicionar phone baseado em diferentes campos que podem conter JIDs
        const jidFields = ['id', 'jid', 'remoteJid', 'from', 'participant', 'author'];
        
        for (const field of jidFields) {
          if (result[field] && typeof result[field] === 'string') {
            const phone = extractPhoneFromJid(result[field]);
            if (phone && !result.phone) {
              result.phone = phone;
              break; // Usar o primeiro phone encontrado
            }
          }
        }
        
        // Processar objetos aninhados
        for (const key in result) {
          if (result[key] && typeof result[key] === 'object') {
            result[key] = addPhoneToObject(result[key]);
          }
        }
        
        return result;
      };
      
      return addPhoneToObject(payload);
    } catch (error) {
      logger.error(`[WebhookEnrichment] Erro ao enriquecer evento genérico:`, error);
      return payload;
    }
  }

  /**
   * Verifica se um evento deve ser enriquecido
   */
  static shouldEnrichEvent(eventType: string): boolean {
    const enrichableEvents = [
      'messages.upsert',
      'contacts.upsert',
      'messages.update',
      'presence.update',
      'groups.update',
      'groups.upsert',
      'group-participants.update',
      'call',
      'chats.update',
      'blocklist.update'
    ];
    
    return enrichableEvents.includes(eventType);
  }

  /**
   * Extrai o phone principal para adicionar na raiz do payload
   */
  private static extractRootPhone(payload: any): string | undefined {
    try {
      // Para messages.upsert - SEMPRE priorizar remoteJid como fonte primária
      if (payload.messages && Array.isArray(payload.messages) && payload.messages.length > 0) {
        const firstMessage = payload.messages[0];
        
        // 1ª PRIORIDADE: Extrair diretamente do remoteJid original
        if (firstMessage.key && firstMessage.key.remoteJid) {
          const phoneFromRemoteJid = extractPhoneFromJid(firstMessage.key.remoteJid);
          if (phoneFromRemoteJid) {
            logger.debug(`[WebhookEnrichment] Phone extraído do remoteJid: ${phoneFromRemoteJid}`);
            return phoneFromRemoteJid;
          }
        }
        
        // 2ª PRIORIDADE: Phone validado (apenas se consistente)
        if (firstMessage.phone && firstMessage.contactInfo?.phoneValidation?.isConsistent) {
          logger.debug(`[WebhookEnrichment] Usando phone validado: ${firstMessage.phone}`);
          return firstMessage.phone;
        }
        
        // 3ª PRIORIDADE: ContactInfo phone (apenas se validado)
        if (firstMessage.contactInfo && firstMessage.contactInfo.phone && firstMessage.contactInfo.phoneValidation?.isConsistent) {
          logger.debug(`[WebhookEnrichment] Usando phone do contactInfo: ${firstMessage.contactInfo.phone}`);
          return firstMessage.contactInfo.phone;
        }
      }
      
      // Buscar phone em diferentes estruturas do payload (fallback)
      if (payload.phone) {
        logger.debug(`[WebhookEnrichment] Usando phone do payload raiz: ${payload.phone}`);
        return payload.phone;
      }
      
      // Para contacts.upsert
      if (Array.isArray(payload) && payload.length > 0) {
        const firstContact = payload[0];
        if (firstContact.phone) {
          return firstContact.phone;
        }
        if (firstContact.id) {
          return extractPhoneFromJid(firstContact.id);
        }
      }
      
      // Para messages.update
      if (payload.updates && Array.isArray(payload.updates) && payload.updates.length > 0) {
        const firstUpdate = payload.updates[0];
        if (firstUpdate.phone) {
          return firstUpdate.phone;
        }
        if (firstUpdate.key && firstUpdate.key.remoteJid) {
          return extractPhoneFromJid(firstUpdate.key.remoteJid);
        }
      }
      
      // Para eventos genéricos (presence.update, chats.update, etc.)
      if (Array.isArray(payload)) {
        for (const item of payload) {
          if (item.phone) {
            return item.phone;
          }
          if (item.id) {
            const phone = extractPhoneFromJid(item.id);
            if (phone) return phone;
          }
          if (item.jid) {
            const phone = extractPhoneFromJid(item.jid);
            if (phone) return phone;
          }
          if (item.remoteJid) {
            const phone = extractPhoneFromJid(item.remoteJid);
            if (phone) return phone;
          }
        }
      } else if (payload && typeof payload === 'object') {
        // Para objetos únicos
        if (payload.id) {
          const phone = extractPhoneFromJid(payload.id);
          if (phone) return phone;
        }
        if (payload.jid) {
          const phone = extractPhoneFromJid(payload.jid);
          if (phone) return phone;
        }
        if (payload.remoteJid) {
          const phone = extractPhoneFromJid(payload.remoteJid);
          if (phone) return phone;
        }
      }
      
      return undefined;
    } catch (error) {
      logger.error('[WebhookEnrichment] Erro ao extrair phone da raiz:', error);
      return undefined;
    }
  }

  /**
   * Obtém estatísticas de mapeamento para uma instância
   */
  static async getMappingStats(instanceId: number): Promise<{
    totalMappings: number;
    activeMappings: number;
    recentActivity: number;
  }> {
    try {
      // Implementação simplificada sem getAllMappings
      return {
        totalMappings: 0,
        activeMappings: 0,
        recentActivity: 0
      };
    } catch (error) {
      logger.error('Erro ao obter estatísticas de mapeamento:', error);
      return {
        totalMappings: 0,
        activeMappings: 0,
        recentActivity: 0
      };
    }
  }
}

export default WebhookEnrichmentMiddleware;
export { EnrichedWebhookPayload };