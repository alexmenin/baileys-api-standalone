import { ContactMapping } from '../models';
import { logger } from '../utils/logger';
import { getWbot } from '../wbot';
import { isJidUser, jidNormalizedUser } from '@itsukichan/baileys';
import ContactMappingCacheService from './ContactMappingCacheService';
import { Op } from 'sequelize';

interface ContactData {
  id?: string;
  name?: string;
  notify?: string;
  verifiedName?: string;
  imgUrl?: string;
  status?: string;
  lid?: string;
  jid?: string;
}

interface EnrichedContact {
  originalId: string;
  jid?: string;
  lid?: string;
  name?: string;
  notify?: string;
  verifiedName?: string;
  imgUrl?: string;
  status?: string;
  preferredId: string;
  isMapped: boolean;
}

class ContactMappingServiceOptimized {
  /**
   * Inicializa o serviço de cache
   */
  static async initialize(): Promise<void> {
    await ContactMappingCacheService.initialize();
  }

  /**
   * Processa evento contacts.upsert com otimizações de cache
   */
  static async processContactsUpsert(instanceId: number, contacts: ContactData[]): Promise<void> {
    try {
      const BATCH_SIZE = 100; // Aumentado para 100 contatos por lote
      const MAX_CONTACTS = 2000; // Aumentado limite máximo
      
      const contactsToProcess = contacts.slice(0, MAX_CONTACTS);
      
      if (contacts.length > MAX_CONTACTS) {
        logger.warn(`[ContactMappingOptimized] Limitando processamento a ${MAX_CONTACTS} contatos de ${contacts.length} recebidos`);
      }
      
      logger.info(`[ContactMappingOptimized] Iniciando processamento otimizado de ${contactsToProcess.length} contatos`);
      
      // Processar em lotes otimizados
      for (let i = 0; i < contactsToProcess.length; i += BATCH_SIZE) {
        const batch = contactsToProcess.slice(i, i + BATCH_SIZE);
        await this.processBatchOptimized(batch);
        
        const processed = Math.min(i + BATCH_SIZE, contactsToProcess.length);
        logger.info(`[ContactMappingOptimized] Processados ${processed}/${contactsToProcess.length} contatos`);
        
        // Pausa menor entre lotes
        if (i + BATCH_SIZE < contactsToProcess.length) {
          await new Promise(resolve => setTimeout(resolve, 50));
        }
      }
      
      logger.info(`[ContactMappingOptimized] Processamento concluído: ${contactsToProcess.length} contatos`);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao processar contacts.upsert:', error);
    }
  }

  /**
   * Processa um lote de contatos de forma otimizada
   */
  private static async processBatchOptimized(contacts: ContactData[]): Promise<void> {
    try {
      // Separar contatos que precisam de mapeamento vs atualização
      const contactsToMap: { jid: string; lid: string; data: ContactData }[] = [];
      const contactsToUpdate: { id: string; data: ContactData }[] = [];
      
      // Classificar contatos
      contacts.forEach(contact => {
        let shouldMap = false;
        let jidToMap = '';
        let lidToMap = '';
        
        if (contact.jid && contact.lid) {
          if (contact.jid.includes('@s.whatsapp.net') && contact.lid.endsWith('@lid')) {
            shouldMap = true;
            jidToMap = contact.jid;
            lidToMap = contact.lid;
          }
        } else if (contact.id && contact.lid) {
          if (contact.id.includes('@s.whatsapp.net') && contact.lid.endsWith('@lid')) {
            shouldMap = true;
            jidToMap = contact.id;
            lidToMap = contact.lid;
          }
        }
        
        if (shouldMap) {
          contactsToMap.push({ jid: jidToMap, lid: lidToMap, data: contact });
        } else if (contact.id) {
          contactsToUpdate.push({ id: contact.id, data: contact });
        }
      });
      
      // Processar mapeamentos em lote
      if (contactsToMap.length > 0) {
        await this.createMappingsBatch(contactsToMap);
      }
      
      // Processar atualizações em lote
      if (contactsToUpdate.length > 0) {
        await this.updateContactsBatch(contactsToUpdate);
      }
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao processar lote:', error);
    }
  }

  /**
   * Cria múltiplos mapeamentos em lote
   */
  private static async createMappingsBatch(mappings: { jid: string; lid: string; data: ContactData }[]): Promise<void> {
    try {
      // Usar upsert em lote do Sequelize
      const mappingData = mappings.map(({ jid, lid, data }) => ({
        instanceId: 0, // Mapeamento universal
        jid,
        lid,
        name: data.name || null,
        notify: data.notify || null,
        verifiedName: data.verifiedName || null,
        imgUrl: data.imgUrl || null,
        status: data.status || null,
        isActive: true,
        lastSeen: new Date()
      }));
      
      // Usar bulkCreate com updateOnDuplicate para performance
      const createdMappings = await ContactMapping.bulkCreate(mappingData, {
        updateOnDuplicate: ['name', 'notify', 'verifiedName', 'imgUrl', 'status', 'lastSeen'],
        returning: true
      });
      
      // Cachear os mapeamentos criados/atualizados
      const cachePromises = createdMappings.map(async (mapping) => {
        const mappingJson = mapping.toJSON() as any;
        if (mapping.jid) {
          await ContactMappingCacheService.setMapping(0, mapping.jid, mappingJson);
        }
        if (mapping.lid) {
          await ContactMappingCacheService.setMapping(0, mapping.lid, mappingJson);
        }
      });
      
      await Promise.allSettled(cachePromises);
      
      logger.debug(`[ContactMappingOptimized] Criados/atualizados ${createdMappings.length} mapeamentos em lote`);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao criar mapeamentos em lote:', error);
    }
  }

  /**
   * Atualiza múltiplos contatos em lote
   */
  private static async updateContactsBatch(updates: { id: string; data: ContactData }[]): Promise<void> {
    try {
      // Buscar mapeamentos existentes em cache primeiro
      const identifiers = updates.map(u => u.id);
      const cachedMappings = await ContactMappingCacheService.findMultipleCached(0, identifiers);
      
      const updatePromises = updates.map(async ({ id, data }) => {
        const existingMapping = cachedMappings.get(id);
        if (existingMapping) {
          await this.updateContactInfo(existingMapping, data);
          // Invalidar cache após atualização
          await ContactMappingCacheService.invalidateMapping(0, existingMapping.jid, existingMapping.lid);
        }
      });
      
      await Promise.allSettled(updatePromises);
      
      logger.debug(`[ContactMappingOptimized] Atualizados ${updates.length} contatos em lote`);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao atualizar contatos em lote:', error);
    }
  }

  /**
   * Cria ou atualiza um mapeamento com cache
   */
  static async createOrUpdateMapping(instanceId: number, jid: string, lid: string, contactData: ContactData = {}): Promise<any> {
    try {
      // Invalidar cache antes da operação
      await ContactMappingCacheService.invalidateMapping(instanceId, jid, lid);
      
      const mapping = await ContactMapping.upsertMapping(instanceId, jid, lid, contactData);
      
      // Cachear o resultado
      if (mapping) {
        const mappingJson = mapping.toJSON() as any;
        if (jid) await ContactMappingCacheService.setMapping(instanceId, jid, mappingJson);
        if (lid) await ContactMappingCacheService.setMapping(instanceId, lid, mappingJson);
      }
      
      return mapping;
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao criar/atualizar mapeamento:', error);
      throw error;
    }
  }

  /**
   * Enriquece um contato com cache otimizado
   */
  static async enrichContact(instanceId: number, contactId: string): Promise<EnrichedContact> {
    try {
      // Buscar no cache primeiro
      const mapping = await ContactMappingCacheService.findByJidOrLidCached(0, contactId);
      
      if (mapping) {
        const preferredId = mapping.lid && mapping.lid !== mapping.jid ? mapping.lid : mapping.jid;
        
        return {
          originalId: contactId,
          jid: mapping.jid,
          lid: mapping.lid,
          name: mapping.name,
          notify: mapping.notify,
          verifiedName: mapping.verifiedName,
          imgUrl: mapping.imgUrl,
          status: mapping.status,
          preferredId: preferredId,
          isMapped: true
        };
      }
      
      // Fallback para lógica original
      if (contactId.endsWith('@lid')) {
        return {
          originalId: contactId,
          jid: undefined,
          lid: contactId,
          preferredId: contactId,
          isMapped: false
        };
      } else if (contactId.includes('@s.whatsapp.net')) {
        return {
          originalId: contactId,
          jid: contactId,
          lid: undefined,
          preferredId: contactId,
          isMapped: false
        };
      }
      
      return {
        originalId: contactId,
        preferredId: contactId,
        isMapped: false
      };
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao enriquecer contato:', error);
      return {
        originalId: contactId,
        preferredId: contactId,
        isMapped: false
      };
    }
  }

  /**
   * Enriquece múltiplos contatos em lote (nova funcionalidade otimizada)
   */
  static async enrichContactsBatch(instanceId: number, contactIds: string[]): Promise<Map<string, EnrichedContact>> {
    const results = new Map<string, EnrichedContact>();
    
    try {
      // Buscar todos os mapeamentos em cache/banco em uma única operação
      const mappings = await ContactMappingCacheService.findMultipleCached(0, contactIds);
      
      contactIds.forEach(contactId => {
        const mapping = mappings.get(contactId);
        
        if (mapping) {
          const preferredId = mapping.lid && mapping.lid !== mapping.jid ? mapping.lid : mapping.jid;
          
          results.set(contactId, {
            originalId: contactId,
            jid: mapping.jid,
            lid: mapping.lid,
            name: mapping.name,
            notify: mapping.notify,
            verifiedName: mapping.verifiedName,
            imgUrl: mapping.imgUrl,
            status: mapping.status,
            preferredId: preferredId,
            isMapped: true
          });
        } else {
          // Fallback para contatos não mapeados
          if (contactId.endsWith('@lid')) {
            results.set(contactId, {
              originalId: contactId,
              jid: undefined,
              lid: contactId,
              preferredId: contactId,
              isMapped: false
            });
          } else if (contactId.includes('@s.whatsapp.net')) {
            results.set(contactId, {
              originalId: contactId,
              jid: contactId,
              lid: undefined,
              preferredId: contactId,
              isMapped: false
            });
          } else {
            results.set(contactId, {
              originalId: contactId,
              preferredId: contactId,
              isMapped: false
            });
          }
        }
      });
      
      logger.debug(`[ContactMappingOptimized] Enriquecidos ${results.size}/${contactIds.length} contatos em lote`);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao enriquecer contatos em lote:', error);
    }
    
    return results;
  }

  /**
   * Obtém o ID preferido com cache
   */
  static async getPreferredId(instanceId: number, contactId: string): Promise<string> {
    try {
      const mapping = await ContactMappingCacheService.findByJidOrLidCached(0, contactId);
      if (mapping && mapping.lid && mapping.lid !== mapping.jid) {
        return mapping.lid;
      }
      return contactId;
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao obter ID preferido:', error);
      return contactId;
    }
  }

  /**
   * Verifica se dois IDs são do mesmo contato com cache
   */
  static async areFromSameContact(instanceId: string, id1: string, id2: string): Promise<boolean> {
    try {
      const [mapping1, mapping2] = await Promise.all([
        ContactMappingCacheService.findByJidOrLidCached(0, id1),
        ContactMappingCacheService.findByJidOrLidCached(0, id2)
      ]);
      
      if (!mapping1 || !mapping2) {
        return id1 === id2;
      }
      
      return mapping1.jid === mapping2.jid;
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao verificar se IDs são do mesmo contato:', error);
      return false;
    }
  }

  /**
   * Busca LID usando Baileys com cache
   */
  static async findLidByJid(instanceId: number, jid: string): Promise<string | null> {
    try {
      if (!jid || !isJidUser(jid)) {
        logger.debug(`[ContactMappingOptimized] JID inválido para busca de LID: ${jid}`);
        return null;
      }
      
      const normalizedJid = jidNormalizedUser(jid);
      
      // Verificar cache primeiro
      const existingMapping = await ContactMappingCacheService.findByJidOrLidCached(0, normalizedJid);
      if (existingMapping && existingMapping.lid) {
        logger.debug(`[ContactMappingOptimized] LID já mapeado (cache): ${normalizedJid} -> ${existingMapping.lid}`);
        return existingMapping.lid;
      }
      
      const socket = getWbot(instanceId);
      if (!socket || !socket.getLidUser) {
        logger.warn(`[ContactMappingOptimized] Socket não disponível para instância ${instanceId}`);
        return null;
      }
      
      logger.debug(`[ContactMappingOptimized] Buscando LID via Baileys para JID: ${normalizedJid}`);
      const lidResults = await socket.getLidUser(normalizedJid);
      
      if (lidResults && lidResults.length > 0) {
        const lid = lidResults[0]?.lid;
        if (lid) {
          logger.info(`[ContactMappingOptimized] LID encontrado via Baileys: ${normalizedJid} -> ${lid}`);
          
          // Criar mapeamento e cachear
          await this.createOrUpdateMapping(0, normalizedJid, lid, {
            name: `Auto-mapped from ${normalizedJid}`
          });
          
          return lid;
        }
      }
      
      logger.debug(`[ContactMappingOptimized] Nenhum LID encontrado para JID: ${normalizedJid}`);
      return null;
    } catch (error) {
      logger.error(`[ContactMappingOptimized] Erro ao buscar LID via Baileys para ${jid}:`, error);
      return null;
    }
  }

  /**
   * Atualiza informações de um contato
   */
  private static async updateContactInfo(mapping: any, contactData: ContactData): Promise<void> {
    try {
      const updateData: any = {
        lastSeen: new Date()
      };
      
      if (contactData.name) updateData.name = contactData.name;
      if (contactData.notify) updateData.notify = contactData.notify;
      if (contactData.verifiedName) updateData.verifiedName = contactData.verifiedName;
      if (contactData.imgUrl) updateData.imgUrl = contactData.imgUrl;
      if (contactData.status) updateData.status = contactData.status;
      
      await mapping.update(updateData);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro ao atualizar informações do contato:', error);
    }
  }

  /**
   * Limpa cache de mapeamentos
   */
  static async clearCache(): Promise<void> {
    await ContactMappingCacheService.clearCache();
  }

  /**
   * Obtém estatísticas do cache
   */
  static async getCacheStats(): Promise<{ keys: number; memory: string }> {
    return ContactMappingCacheService.getCacheStats();
  }

  /**
   * Pré-carrega mapeamentos frequentes no cache
   */
  static async preloadFrequentMappings(instanceId: number, limit: number = 1000): Promise<void> {
    try {
      logger.info(`[ContactMappingOptimized] Pré-carregando ${limit} mapeamentos mais recentes`);
      
      const recentMappings = await ContactMapping.findAll({
        where: {
          instanceId,
          isActive: true
        },
        order: [['updatedAt', 'DESC']],
        limit
      });
      
      const cachePromises = recentMappings.map(async (mapping) => {
        const mappingJson = mapping.toJSON() as any;
        if (mapping.jid) {
          await ContactMappingCacheService.setMapping(instanceId, mapping.jid, mappingJson);
        }
        if (mapping.lid) {
          await ContactMappingCacheService.setMapping(instanceId, mapping.lid, mappingJson);
        }
      });
      
      await Promise.allSettled(cachePromises);
      
      logger.info(`[ContactMappingOptimized] Pré-carregamento concluído: ${recentMappings.length} mapeamentos`);
    } catch (error) {
      logger.error('[ContactMappingOptimized] Erro no pré-carregamento:', error);
    }
  }
}

export default ContactMappingServiceOptimized;