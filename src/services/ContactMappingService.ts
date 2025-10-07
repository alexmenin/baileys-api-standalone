import { ContactMapping } from '../models';
import { logger } from '../utils/logger';
import { getWbot } from '../wbot';
import { isJidUser, jidNormalizedUser } from '@itsukichan/baileys';
import LidHandlerService from './LidHandlerService';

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
  preferredId: string; // O ID que deve ser usado para resposta
  isMapped: boolean;
  validationErrors?: string[]; // Erros de validação encontrados durante o enriquecimento
  // Novos campos baseados na Evolution API
  normalizedJid?: string;
  senderPn?: string;
  isLidFormat?: boolean;
  lidInfo?: {
    isLidFormat: boolean;
    originalRemoteJid: string;
    normalizedJid: string;
    lid?: string;
    senderPn?: string;
  };
}

class ContactMappingService {
  private static readonly BATCH_SIZE = 100;
  private static readonly CACHE_TTL = 5 * 60 * 1000; // 5 minutos
  private static readonly MAX_RETRIES = 3;
  private static readonly RETRY_DELAY = 1000; // 1 segundo
  private static enrichmentSet = new Set<string>(); // Guarda contra recursão

  /**
   * Processa evento contacts.upsert e atualiza mapeamentos
   * O contacts.upsert já vem com pré-mapeamento dos contatos salvos
   * Otimizado para processar grandes volumes de contatos
   * Usa instanceId=0 (global) pois LID é identificação global do WhatsApp
   */
  static async processContactsUpsert(instanceId: number, contacts: ContactData[]): Promise<void> {
    try {
      const BATCH_SIZE = 50; // Processar em lotes de 50 contatos
      const MAX_CONTACTS = 1000; // Limite máximo para evitar sobrecarga
      
      // Limitar número de contatos processados
      const contactsToProcess = contacts.slice(0, MAX_CONTACTS);
      
      if (contacts.length > MAX_CONTACTS) {
        logger.warn(`[ContactMapping] Limitando processamento a ${MAX_CONTACTS} contatos de ${contacts.length} recebidos`);
      }
      
      logger.info(`[ContactMapping] Iniciando processamento de ${contactsToProcess.length} contatos em lotes de ${BATCH_SIZE}`);
      
      // Processar em lotes para evitar sobrecarga de memória
      for (let i = 0; i < contactsToProcess.length; i += BATCH_SIZE) {
        const batch = contactsToProcess.slice(i, i + BATCH_SIZE);
        const batchPromises = [];
        
        for (const contact of batch) {
          // APENAS mapear quando há AMBOS jid (@s.whatsapp.net) E lid (@lid)
          let shouldMap = false;
          let jidToMap = '';
          let lidToMap = '';
          
          // Verificar se temos AMBOS jid e lid válidos
          if (contact.jid && contact.lid) {
            // Verificar se jid é @s.whatsapp.net e lid é @lid
            if (contact.jid.includes('@s.whatsapp.net') && contact.lid.endsWith('@lid')) {
              shouldMap = true;
              jidToMap = contact.jid;
              lidToMap = contact.lid;
            }
          } else if (contact.id && contact.lid) {
            // Verificar se id é @s.whatsapp.net e lid é @lid
            if (contact.id.includes('@s.whatsapp.net') && contact.lid.endsWith('@lid')) {
              shouldMap = true;
              jidToMap = contact.id;
              lidToMap = contact.lid;
            }
          }
          
          if (shouldMap) {
            // Mapeamento universal (instanceId = 0 para ser global)
            batchPromises.push(
              this.createOrUpdateMapping(0, jidToMap, lidToMap, contact)
                .then(() => logger.debug(`[ContactMapping] Mapeamento universal: ${jidToMap} <-> ${lidToMap}`))
                .catch(err => logger.error(`[ContactMapping] Erro ao mapear ${jidToMap}:`, err))
            );
          } else if (contact.id) {
            // Apenas atualizar informações se já existe mapeamento universal
            batchPromises.push(
              ContactMapping.findByJidOrLid(0, contact.id)
                .then(existingMapping => {
                  if (existingMapping) {
                    return this.updateContactInfo(existingMapping, contact)
                      .then(() => logger.debug(`[ContactMapping] Contato universal atualizado: ${contact.id}`));
                  }
                })
                .catch(err => logger.error(`[ContactMapping] Erro ao atualizar ${contact.id}:`, err))
            );
          }
        }
        
        // Aguardar conclusão do lote atual antes de processar o próximo
        await Promise.allSettled(batchPromises);
        
        // Log de progresso
        const processed = Math.min(i + BATCH_SIZE, contactsToProcess.length);
        logger.info(`[ContactMapping] Processados ${processed}/${contactsToProcess.length} contatos`);
        
        // Pequena pausa entre lotes para não sobrecarregar o sistema
        if (i + BATCH_SIZE < contactsToProcess.length) {
          await new Promise(resolve => setTimeout(resolve, 100));
        }
      }
      
      logger.info(`[ContactMapping] Processamento concluído: ${contactsToProcess.length} contatos`);
    } catch (error) {
      logger.error('[ContactMapping] Erro ao processar contacts.upsert:', error);
    }
  }

  /**
   * Cria ou atualiza mapeamento de contato com validação aprimorada
   * Evita conflitos e duplicatas no mapeamento
   */
  static async createOrUpdateMapping(
    instanceId: number,
    jid: string | null,
    lid: string | null,
    contactData: ContactData = {}
  ): Promise<any> {
    try {
      // Validação de entrada
      if (!jid && !lid) {
        logger.warn('[ContactMapping] Tentativa de criar mapeamento sem JID nem LID');
        return null;
      }

      // Verificar conflitos existentes antes de criar/atualizar
      const conflictCheck = await this.checkForMappingConflicts(instanceId, jid, lid);
      if (conflictCheck.hasConflict) {
        logger.warn(`[ContactMapping] Conflito detectado: ${conflictCheck.reason}. Usando mapeamento existente.`);
        return conflictCheck.existingMapping;
      }

      // Usar ContactMapping.upsertMapping para evitar duplicatas
      return await ContactMapping.upsertMapping(instanceId, jid, lid, contactData);
    } catch (error) {
      logger.error('[ContactMapping] Erro ao criar/atualizar mapeamento:', error);
      throw error;
    }
  }

  /**
   * Verifica conflitos potenciais no mapeamento
   */
  private static async checkForMappingConflicts(
    instanceId: number,
    jid: string | null,
    lid: string | null
  ): Promise<{
    hasConflict: boolean;
    reason?: string;
    existingMapping?: any;
  }> {
    try {
      // Verificar se JID já está mapeado com LID diferente
      if (jid) {
        const existingJidMapping = await ContactMapping.findByJid(instanceId, jid);
        if (existingJidMapping && lid && existingJidMapping.lid && existingJidMapping.lid !== lid) {
          return {
            hasConflict: true,
            reason: `JID ${jid} já mapeado com LID diferente: ${existingJidMapping.lid} vs ${lid}`,
            existingMapping: existingJidMapping
          };
        }
      }

      // Verificar se LID já está mapeado com JID diferente
      if (lid) {
        const existingLidMapping = await ContactMapping.findByLid(instanceId, lid);
        if (existingLidMapping && jid && existingLidMapping.jid && existingLidMapping.jid !== jid) {
          return {
            hasConflict: true,
            reason: `LID ${lid} já mapeado com JID diferente: ${existingLidMapping.jid} vs ${jid}`,
            existingMapping: existingLidMapping
          };
        }
      }

      return { hasConflict: false };
    } catch (error) {
      logger.error('[ContactMapping] Erro ao verificar conflitos:', error);
      return { hasConflict: false };
    }
  }

  /**
   * Enriquece um contato com informações de mapeamento JID/LID
   * Versão otimizada que evita recursão infinita
   */
  static async enrichContact(instanceId: number, contactId: string): Promise<EnrichedContact> {
    const enrichmentKey = `${instanceId}:${contactId}`;
    
    // Guarda contra recursão
    if (this.enrichmentSet.has(enrichmentKey)) {
      logger.warn(`[ContactMapping] Recursão detectada para ${contactId}, retornando dados básicos`);
      return {
        originalId: contactId,
        jid: contactId,
        lid: null,
        preferredId: contactId,
        isMapped: false,
        isLidFormat: contactId.endsWith('@lid'),
        normalizedJid: contactId
      };
    }

    this.enrichmentSet.add(enrichmentKey);
    
    try {
      // Verificar primeiro se há mapeamento existente para evitar processamento desnecessário
      const mapping = await ContactMapping.findByJidOrLid(0, contactId);
      
      if (mapping) {
        // Se há mapeamento, usar as informações mapeadas sem chamar LidHandlerService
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
          isMapped: true,
          // Campos básicos sem LidHandlerService para evitar recursão
          normalizedJid: mapping.jid,
          isLidFormat: contactId.endsWith('@lid'),
          lidInfo: {
            isLidFormat: contactId.endsWith('@lid'),
            originalRemoteJid: contactId,
            normalizedJid: mapping.jid || contactId,
            lid: mapping.lid
          }
        };
      }

      // Se não há mapeamento, usar processamento básico sem LidHandlerService
      const isLidFormat = contactId.endsWith('@lid');
      const normalizedJid = isLidFormat ? contactId : (isJidUser(contactId) ? jidNormalizedUser(contactId) : contactId);
      
      return {
        originalId: contactId,
        jid: isLidFormat ? undefined : normalizedJid,
        preferredId: contactId,
        isMapped: false,
        // Campos básicos sem LidHandlerService
        normalizedJid: normalizedJid,
        isLidFormat: isLidFormat,
        lidInfo: {
          isLidFormat: isLidFormat,
          originalRemoteJid: contactId,
          normalizedJid: normalizedJid
        }
      };
    } catch (error) {
      logger.error('[ContactMapping] Erro ao enriquecer contato:', error);
      return {
        originalId: contactId,
        preferredId: contactId,
        isMapped: false,
        validationErrors: [`Erro ao processar contato: ${error.message}`]
      };
    } finally {
      this.enrichmentSet.delete(enrichmentKey);
    }
  }

  /**
   * Obtém o ID preferido para resposta
   * Se há LID mapeado, usar LID; senão usar o JID original
   * Usa mapeamento universal (independente de instância)
   */
  static async getPreferredId(instanceId: number, contactId: string): Promise<string> {
    try {
      // Usar instanceId=0 (global) pois LID é identificação global do WhatsApp
      const mapping = await ContactMapping.findByJidOrLid(0, contactId);
      
      if (mapping) {
        // Usar o campo isLid para determinar qual ID retornar
        // Se isLid=true, significa que o contato original veio como @lid, então retornar LID
        // Se isLid=false, significa que o contato original veio como @s.whatsapp.net, então retornar JID
        if (mapping.isLid && mapping.lid) {
          return mapping.lid;
        } else if (!mapping.isLid && mapping.jid) {
          return mapping.jid;
        }
        // Fallback: se não há o tipo preferido, usar o que estiver disponível
        else if (mapping.jid) {
          return mapping.jid;
        } else if (mapping.lid) {
          return mapping.lid;
        }
      }
      
      // Senão, usar o ID original
      return contactId;
    } catch (error) {
      logger.error('[ContactMapping] Erro ao obter ID preferido:', error);
      return contactId;
    }
  }

  /**
   * Verifica se dois IDs pertencem ao mesmo contato
   * Usa mapeamento universal (independente de instância)
   * Integrado com LidHandlerService para melhor comparação
   */
  static async areFromSameContact(
    instanceId: string,
    id1: string,
    id2: string
  ): Promise<boolean> {
    try {
      // Usar LidHandlerService para comparação avançada
      const sameContact = await LidHandlerService.areFromSameContact(parseInt(instanceId), id1, id2);
      if (sameContact) {
        return true;
      }

      // Fallback para método tradicional
      const mapping1 = await ContactMapping.findByJidOrLid(0, id1);
      const mapping2 = await ContactMapping.findByJidOrLid(0, id2);

      if (!mapping1 || !mapping2) {
        return id1 === id2;
      }

      return mapping1.jid === mapping2.jid;
    } catch (error) {
      logger.error('Erro ao verificar se IDs são do mesmo contato:', error);
      return false;
    }
  }

  /**
   * Busca LID usando o método getLidUser do Baileys
   * Integração direta com a API do WhatsApp
   */
  static async findLidByJid(instanceId: number, jid: string): Promise<string | null> {
    try {
      if (!jid || !isJidUser(jid)) {
        logger.debug(`[ContactMapping] JID inválido para busca de LID: ${jid}`);
        return null;
      }

      const normalizedJid = jidNormalizedUser(jid);
      
      // Verificar se já existe mapeamento para este JID (sempre global)
      const existingMapping = await ContactMapping.findOne({
        where: {
          instanceId: 0, // Mapeamentos sempre globais pois LID é identificação global do WhatsApp
          jid: normalizedJid,
          isActive: true
        }
      });
      
      // Se já existe mapeamento com LID, retornar o LID existente
      if (existingMapping && existingMapping.lid) {
        logger.debug(`[ContactMapping] LID já mapeado: ${normalizedJid} -> ${existingMapping.lid}`);
        return existingMapping.lid;
      }

      const socket = getWbot(instanceId);
      if (!socket || !socket.getLidUser) {
        logger.warn(`[ContactMapping] Socket não disponível ou método getLidUser não encontrado para instância ${instanceId}`);
        return null;
      }

      logger.debug(`[ContactMapping] Buscando LID via Baileys para JID: ${normalizedJid}`);
      
      const lidResults = await socket.getLidUser(normalizedJid);
      
      if (lidResults && lidResults.length > 0) {
        const lid = lidResults[0]?.lid;
        if (lid) {
          logger.info(`[ContactMapping] LID encontrado via Baileys: ${normalizedJid} -> ${lid}`);
          
          // Criar/atualizar mapeamento automaticamente
          await this.createOrUpdateMapping(0, normalizedJid, lid, {
            name: `Auto-mapped from ${normalizedJid}`
          });
          
          return lid;
        }
      }
      
      logger.debug(`[ContactMapping] Nenhum LID encontrado para JID: ${normalizedJid}`);
      return null;
    } catch (error) {
      logger.error(`[ContactMapping] Erro ao buscar LID via Baileys para ${jid}:`, error);
      return null;
    }
  }

  /**
   * Verifica se um número existe no WhatsApp e obtém JID/LID
   * Usa o método onWhatsApp do Baileys com validação aprimorada
   */
  static async checkAndMapPhoneNumber(instanceId: number, phoneNumber: string): Promise<{
    exists: boolean;
    jid?: string;
    lid?: string;
    mapped: boolean;
    validationErrors?: string[];
  }> {
    const validationErrors: string[] = [];
    
    try {
      const socket = getWbot(instanceId);
      if (!socket) {
        const error = `Socket não disponível para instância ${instanceId}`;
        logger.warn(`[ContactMapping] ${error}`);
        validationErrors.push(error);
        return { exists: false, mapped: false, validationErrors };
      }

      // Normalizar e validar número de telefone
      const cleanPhone = phoneNumber.replace(/[^0-9]/g, '');
      
      // Validações básicas do número
      if (!cleanPhone || cleanPhone.length < 8) {
        const error = `Número de telefone inválido: ${phoneNumber} (muito curto)`;
        logger.warn(`[ContactMapping] ${error}`);
        validationErrors.push(error);
        return { exists: false, mapped: false, validationErrors };
      }
      
      if (cleanPhone.length > 15) {
        const error = `Número de telefone inválido: ${phoneNumber} (muito longo)`;
        logger.warn(`[ContactMapping] ${error}`);
        validationErrors.push(error);
        return { exists: false, mapped: false, validationErrors };
      }
      
      logger.debug(`[ContactMapping] Verificando número no WhatsApp: ${cleanPhone}`);
      
      // Alternativa ao onWhatsApp removido no Baileys 7.x
      // Construir JID e tentar verificar presença
      const jid = `${cleanPhone}@s.whatsapp.net`;
      let exists = false;
      
      try {
        await socket.presenceSubscribe(jid);
        exists = true;
        logger.info(`[ContactMapping] Número existe no WhatsApp: ${cleanPhone}`);
      } catch (error) {
        logger.debug(`[ContactMapping] Número não existe no WhatsApp: ${cleanPhone} - ${error.message}`);
        exists = false;
      }
      
      if (exists) {
        let mapped = false;
        const resultJid = jid;
        const resultLid = null; // LID não pode ser determinado sem onWhatsApp
        
        // Verificar se já existe mapeamento
        const existingMapping = await ContactMapping.findOne({
          where: {
            instanceId: 0, // Mapeamento universal
            jid: resultJid
          }
        });
        
        if (!existingMapping) {
          // Criar mapeamento básico
          await this.createOrUpdateMapping(0, resultJid, resultLid, {
            name: `Auto-mapped from phone ${cleanPhone}`,
            notify: `Phone ${cleanPhone}`
          });
          mapped = true;
          logger.info(`[ContactMapping] Mapeamento criado automaticamente: ${resultJid}`);
        } else {
          mapped = true;
        }
        
        return {
          exists: true,
          jid: resultJid,
          lid: resultLid,
          mapped,
          validationErrors: validationErrors.length > 0 ? validationErrors : undefined
        };
      }
      
      logger.debug(`[ContactMapping] Número não existe no WhatsApp: ${cleanPhone}`);
      return { exists: false, mapped: false, validationErrors: validationErrors.length > 0 ? validationErrors : undefined };
    } catch (error) {
      const errorMsg = `Erro ao verificar número ${phoneNumber} via Baileys: ${error.message}`;
      logger.error(`[ContactMapping] ${errorMsg}`, error);
      validationErrors.push(errorMsg);
      return { exists: false, mapped: false, validationErrors };
    }
  }



  /**
   * Método otimizado para enriquecer contato com busca automática via Baileys
   * Inclui validação robusta e tratamento de erros
   */
  static async enrichContactWithBaileysLookup(instanceId: number, contactId: string): Promise<EnrichedContact> {
    const validationErrors: string[] = [];
    
    try {
      // Validar entrada
      if (!contactId || typeof contactId !== 'string') {
        const error = `ContactId inválido: ${contactId}`;
        logger.warn(`[ContactMapping] ${error}`);
        validationErrors.push(error);
        return {
          originalId: contactId || 'undefined',
          preferredId: contactId || 'undefined',
          isMapped: false,
          validationErrors
        };
      }
      
      // Validar formato do contactId
      if (!contactId.includes('@')) {
        const error = `ContactId não contém domínio: ${contactId}`;
        logger.warn(`[ContactMapping] ${error}`);
        validationErrors.push(error);
      }
      
      // Primeiro tentar enriquecimento normal
      const enrichedContact = await this.enrichContact(instanceId, contactId);
      
      // Se já está mapeado, validar consistência do mapeamento
      if (enrichedContact.isMapped) {
        // Validar se JID e LID são consistentes
        if (enrichedContact.jid && enrichedContact.lid) {
          const phoneFromJid = enrichedContact.jid.split('@')[0];
          const phoneFromLid = enrichedContact.lid.split('@')[0];
          
          if (phoneFromJid !== phoneFromLid) {
            const error = `Inconsistência no mapeamento: JID phone ${phoneFromJid} != LID phone ${phoneFromLid}`;
            logger.error(`[ContactMapping] ${error}`);
            validationErrors.push(error);
          }
        }
        
        return {
          ...enrichedContact,
          validationErrors: validationErrors.length > 0 ? validationErrors : undefined
        };
      }
      
      // Se é um JID e não tem mapeamento, tentar buscar LID via Baileys
      if (contactId.includes('@s.whatsapp.net')) {
        logger.debug(`[ContactMapping] Tentando buscar LID via Baileys para: ${contactId}`);
        
        // Validar se o JID tem formato correto
        const phoneFromJid = contactId.split('@')[0];
        if (!/^\d+$/.test(phoneFromJid)) {
          const error = `JID não contém número válido: ${contactId}`;
          logger.warn(`[ContactMapping] ${error}`);
          validationErrors.push(error);
        } else {
          try {
            const lid = await this.findLidByJid(instanceId, contactId);
            
            if (lid) {
              // Validar consistência do LID encontrado
              const phoneFromLid = lid.split('@')[0];
              if (phoneFromJid !== phoneFromLid) {
                const error = `LID encontrado inconsistente: JID phone ${phoneFromJid} != LID phone ${phoneFromLid}`;
                logger.error(`[ContactMapping] ${error}`);
                validationErrors.push(error);
              } else {
                logger.info(`[ContactMapping] LID encontrado e validado: ${contactId} -> ${lid}`);
                // Reprocessar enriquecimento após criar mapeamento
                const reprocessedContact = await this.enrichContact(instanceId, contactId);
                return {
                  ...reprocessedContact,
                  validationErrors: validationErrors.length > 0 ? validationErrors : undefined
                };
              }
            } else {
              logger.debug(`[ContactMapping] Nenhum LID encontrado para: ${contactId}`);
            }
          } catch (lidError) {
            const error = `Erro ao buscar LID via Baileys: ${lidError.message}`;
            logger.error(`[ContactMapping] ${error}`);
            validationErrors.push(error);
          }
        }
      } else if (contactId.endsWith('@lid')) {
        // Validar formato do LID
        const phoneFromLid = contactId.split('@')[0];
        if (!/^\d+$/.test(phoneFromLid)) {
          const error = `LID não contém número válido: ${contactId}`;
          logger.warn(`[ContactMapping] ${error}`);
          validationErrors.push(error);
        }
      }
      
      return {
        ...enrichedContact,
        validationErrors: validationErrors.length > 0 ? validationErrors : undefined
      };
    } catch (error) {
      const errorMsg = `Erro no enriquecimento com lookup Baileys: ${error.message}`;
      logger.error(`[ContactMapping] ${errorMsg}`, error);
      validationErrors.push(errorMsg);
      return {
        originalId: contactId,
        preferredId: contactId,
        isMapped: false,
        validationErrors
      };
    }
  }

  /**
   * Processa um contato para garantir mapeamento LID
   * Usado para todas as mensagens (entrada e saída)
   */
  static async ensureLidMapping(instanceId: number, contactId: string, contactName?: string): Promise<string> {
    try {
      if (!contactId) {
        return contactId;
      }

      // Se já é um LID, retornar como está
      if (contactId.endsWith('@lid')) {
        return contactId;
      }

      // Se é um JID, tentar buscar/criar mapeamento para LID
      if (contactId.endsWith('@s.whatsapp.net')) {
        const lid = await this.findLidByJid(instanceId, contactId);
        
        if (lid) {
          logger.debug(`[ContactMapping] Usando LID mapeado: ${contactId} -> ${lid}`);
          return lid;
        } else {
          logger.debug(`[ContactMapping] Mantendo JID (LID não encontrado): ${contactId}`);
          return contactId;
        }
      }

      // Para outros tipos de ID, retornar como está
      return contactId;
    } catch (error) {
      logger.error(`[ContactMapping] Erro ao garantir mapeamento LID para ${contactId}:`, error);
      return contactId;
    }
  }

  /**
   * Deduplica contatos baseado em múltiplos identificadores (JID, LID, phone)
   * Remove duplicatas e consolida informações em um único registro
   * Considera os três formatos distintos de JID do WhatsApp:
   * - Grupos: ${jid_1} (formato: groupId@g.us)
   * - Telefone: ${jid_2} (formato: phoneNumber@s.whatsapp.net)
   * - LID: ${jid_3} (formato: lidId@lid)
   */
  static async deduplicateContacts(instanceId: number): Promise<{
    duplicatesFound: number;
    duplicatesRemoved: number;
    consolidatedContacts: number;
    validationErrors?: string[];
  }> {
    const validationErrors: string[] = [];
    let duplicatesFound = 0;
    let duplicatesRemoved = 0;
    let consolidatedContacts = 0;

    try {
      logger.info(`[ContactMapping] Iniciando deduplicação de contatos para instância ${instanceId}`);

      // Buscar todos os mapeamentos da instância
      const allMappings = await ContactMapping.findAll({
        where: {
          instanceId: instanceId,
          isActive: true
        },
        order: [['createdAt', 'ASC']] // Manter o mais antigo como principal
      });

      if (allMappings.length === 0) {
        logger.info(`[ContactMapping] Nenhum mapeamento encontrado para deduplicação`);
        return { duplicatesFound: 0, duplicatesRemoved: 0, consolidatedContacts: 0 };
      }

      // Função para identificar o tipo de JID
      const getJidType = (jid: string): 'group' | 'phone' | 'lid' | 'unknown' => {
        if (!jid) return 'unknown';
        if (jid.includes('@g.us')) return 'group';
        if (jid.includes('@s.whatsapp.net')) return 'phone';
        if (jid.includes('@lid')) return 'lid';
        return 'unknown';
      };

      // Função para extrair identificador base do JID
      const extractBaseIdentifier = (jid: string): string | null => {
        if (!jid) return null;
        const jidType = getJidType(jid);
        const baseId = jid.split('@')[0];
        
        switch (jidType) {
          case 'group':
            // Para grupos, usar o ID completo como identificador único
            return `group_${baseId}`;
          case 'phone':
            // Para telefones, validar se é numérico
            if (/^\d+$/.test(baseId)) {
              return `phone_${baseId}`;
            }
            return null;
          case 'lid':
            // Para LID, usar o ID completo
            return `lid_${baseId}`;
          default:
            return null;
        }
      };

      // Agrupar por identificador base extraído
      const identifierGroups = new Map<string, any[]>();
      
      for (const mapping of allMappings) {
        const identifiers = new Set<string>();
        
        // Extrair identificadores de JID e LID
        if (mapping.jid) {
          const jidType = getJidType(mapping.jid);
          const identifier = extractBaseIdentifier(mapping.jid);
          
          if (identifier) {
            identifiers.add(identifier);
            logger.debug(`[ContactMapping] JID ${mapping.jid} identificado como tipo '${jidType}' com identificador '${identifier}'`);
          }
        }
        
        if (mapping.lid) {
          const lidType = getJidType(mapping.lid);
          const identifier = extractBaseIdentifier(mapping.lid);
          
          if (identifier) {
            identifiers.add(identifier);
            logger.debug(`[ContactMapping] LID ${mapping.lid} identificado como tipo '${lidType}' com identificador '${identifier}'`);
          }
        }
        
        // Agrupar por cada identificador encontrado
        for (const identifier of identifiers) {
          if (!identifierGroups.has(identifier)) {
            identifierGroups.set(identifier, []);
          }
          identifierGroups.get(identifier)!.push(mapping);
        }
      }

      // Processar grupos com duplicatas
       for (const [identifier, mappings] of identifierGroups) {
         if (mappings.length > 1) {
           duplicatesFound += mappings.length - 1;
           logger.info(`[ContactMapping] Encontradas ${mappings.length} duplicatas para identificador ${identifier}`);
           
           try {
             // Consolidar informações no mapeamento mais antigo
             const primaryMapping = mappings[0]; // Primeiro (mais antigo)
             const duplicateMappings = mappings.slice(1);
             
             // Consolidar dados dos duplicados no principal
             const consolidatedData: any = {
               name: primaryMapping.name,
               notify: primaryMapping.notify,
               verifiedName: primaryMapping.verifiedName,
               imgUrl: primaryMapping.imgUrl,
               status: primaryMapping.status,
               lastSeen: new Date()
             };
             
             // Mesclar informações dos duplicados (priorizar informações mais completas)
             for (const duplicate of duplicateMappings) {
               if (!consolidatedData.name && duplicate.name) {
                 consolidatedData.name = duplicate.name;
               }
               if (!consolidatedData.notify && duplicate.notify) {
                 consolidatedData.notify = duplicate.notify;
               }
               if (!consolidatedData.verifiedName && duplicate.verifiedName) {
                 consolidatedData.verifiedName = duplicate.verifiedName;
               }
               if (!consolidatedData.imgUrl && duplicate.imgUrl) {
                 consolidatedData.imgUrl = duplicate.imgUrl;
               }
               if (!consolidatedData.status && duplicate.status) {
                 consolidatedData.status = duplicate.status;
               }
               
               // Manter o JID e LID mais completos (respeitando os tipos)
               if (!primaryMapping.jid && duplicate.jid) {
                 const duplicateJidType = getJidType(duplicate.jid);
                 const primaryJidType = primaryMapping.jid ? getJidType(primaryMapping.jid) : null;
                 
                 // Só consolidar se for do mesmo tipo ou se o principal não tiver JID
                 if (!primaryJidType || duplicateJidType === primaryJidType) {
                   consolidatedData.jid = duplicate.jid;
                 }
               }
               
               if (!primaryMapping.lid && duplicate.lid) {
                 const duplicateLidType = getJidType(duplicate.lid);
                 const primaryLidType = primaryMapping.lid ? getJidType(primaryMapping.lid) : null;
                 
                 // Só consolidar se for do mesmo tipo ou se o principal não tiver LID
                 if (!primaryLidType || duplicateLidType === primaryLidType) {
                   consolidatedData.lid = duplicate.lid;
                 }
               }
             }
             
             // Atualizar o mapeamento principal
             await primaryMapping.update(consolidatedData);
             
             // Remover duplicados
             for (const duplicate of duplicateMappings) {
               await duplicate.update({ isActive: false });
               duplicatesRemoved++;
               logger.debug(`[ContactMapping] Duplicado removido: ${duplicate.jid || duplicate.lid}`);
             }
             
             consolidatedContacts++;
             logger.info(`[ContactMapping] Contato consolidado para identificador ${identifier}: ${duplicateMappings.length} duplicados removidos`);
             
           } catch (consolidationError) {
             const error = `Erro ao consolidar duplicados para identificador ${identifier}: ${consolidationError.message}`;
             logger.error(`[ContactMapping] ${error}`);
             validationErrors.push(error);
           }
         }
       }

      logger.info(`[ContactMapping] Deduplicação concluída: ${duplicatesFound} duplicatas encontradas, ${duplicatesRemoved} removidas, ${consolidatedContacts} contatos consolidados`);
      
      return {
        duplicatesFound,
        duplicatesRemoved,
        consolidatedContacts,
        validationErrors: validationErrors.length > 0 ? validationErrors : undefined
      };
      
    } catch (error) {
      const errorMsg = `Erro na deduplicação de contatos: ${error.message}`;
      logger.error(`[ContactMapping] ${errorMsg}`, error);
      validationErrors.push(errorMsg);
      return {
        duplicatesFound: 0,
        duplicatesRemoved: 0,
        consolidatedContacts: 0,
        validationErrors
      };
    }
  }

  /**
   * Atualiza informações de um contato existente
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
      logger.error('[ContactMapping] Erro ao atualizar informações do contato:', error);
    }
  }

}

export default ContactMappingService;
export { EnrichedContact, ContactData };