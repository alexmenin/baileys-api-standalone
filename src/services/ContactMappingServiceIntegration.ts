import ContactMappingService from './ContactMappingService';
import ContactMappingServiceOptimized from './ContactMappingServiceOptimized';
import ContactMappingCacheService from './ContactMappingCacheService';
import { logger } from '../utils/logger';

/**
 * Serviço de integração que permite migração gradual do ContactMappingService
 * para a versão otimizada com cache Redis
 */
class ContactMappingServiceIntegration {
  private useOptimized: boolean;
  private cacheInitialized: boolean = false;

  constructor() {
    // Verificar se deve usar a versão otimizada via variável de ambiente
    this.useOptimized = process.env.USE_OPTIMIZED_CONTACT_MAPPING === 'true';
    
    if (this.useOptimized) {
      this.initializeCache();
    }
    
    logger.info(`ContactMappingService: Usando versão ${this.useOptimized ? 'OTIMIZADA' : 'ORIGINAL'}`);
  }

  /**
   * Inicializa o cache Redis se necessário
   */
  private async initializeCache(): Promise<void> {
    try {
      await ContactMappingCacheService.initialize();
      this.cacheInitialized = true;
      logger.info('Cache Redis inicializado com sucesso');
    } catch (error) {
      logger.error('Erro ao inicializar cache Redis, usando versão original:', error);
      this.useOptimized = false;
    }
  }

  /**
   * Processa eventos contacts.upsert
   */
  async processContactsUpsert(instanceId: number, contacts: any[]): Promise<void> {
    try {
      if (this.useOptimized && this.cacheInitialized) {
        await ContactMappingServiceOptimized.processContactsUpsert(instanceId, contacts);
      } else {
        await ContactMappingService.processContactsUpsert(instanceId, contacts);
      }
    } catch (error) {
      logger.error('Erro no processContactsUpsert, fallback para versão original:', error);
      if (this.useOptimized) {
        await ContactMappingService.processContactsUpsert(instanceId, contacts);
      } else {
        throw error;
      }
    }
  }

  /**
   * Cria ou atualiza mapeamento de contato
   */
  async createOrUpdateMapping(
    instanceId: number,
    jid?: string,
    lid?: string,
    contactData?: any
  ): Promise<any> {
    try {
      if (this.useOptimized && this.cacheInitialized) {
        return await ContactMappingServiceOptimized.createOrUpdateMapping(instanceId, jid, lid, contactData);
      } else {
        return await ContactMappingService.createOrUpdateMapping(instanceId, jid, lid, contactData);
      }
    } catch (error) {
      logger.error('Erro no createOrUpdateMapping, fallback para versão original:', error);
      if (this.useOptimized) {
        return await ContactMappingService.createOrUpdateMapping(instanceId, jid, lid, contactData);
      } else {
        throw error;
      }
    }
  }

  /**
   * Enriquece dados de contato
   */
  async enrichContact(instanceId: number, contactId: string): Promise<any> {
    try {
      if (this.useOptimized && this.cacheInitialized) {
        return await ContactMappingServiceOptimized.enrichContact(instanceId, contactId);
      } else {
        return await ContactMappingService.enrichContact(instanceId, contactId);
      }
    } catch (error) {
      logger.error('Erro no enrichContact, fallback para versão original:', error);
      if (this.useOptimized) {
        return await ContactMappingService.enrichContact(instanceId, contactId);
      } else {
        throw error;
      }
    }
  }

  /**
   * Obtém ID preferido (LID ou JID)
   */
  async getPreferredId(instanceId: number, contactId: string): Promise<string | null> {
    try {
      if (this.useOptimized && this.cacheInitialized) {
        return await ContactMappingServiceOptimized.getPreferredId(instanceId, contactId);
      } else {
        return await ContactMappingService.getPreferredId(instanceId, contactId);
      }
    } catch (error) {
      logger.error('Erro no getPreferredId, fallback para versão original:', error);
      if (this.useOptimized) {
        return await ContactMappingService.getPreferredId(instanceId, contactId);
      } else {
        throw error;
      }
    }
  }

  /**
   * Verifica se dois IDs pertencem ao mesmo contato
   */
  async areFromSameContact(instanceId: number, id1: string, id2: string): Promise<boolean> {
    const instanceIdStr = instanceId.toString();
    try {
      if (this.useOptimized && this.cacheInitialized) {
        return await ContactMappingServiceOptimized.areFromSameContact(instanceIdStr, id1, id2);
      } else {
        return await ContactMappingService.areFromSameContact(instanceIdStr, id1, id2);
      }
    } catch (error) {
      logger.error('Erro no areFromSameContact, fallback para versão original:', error);
      if (this.useOptimized) {
        return await ContactMappingService.areFromSameContact(instanceIdStr, id1, id2);
      } else {
        throw error;
      }
    }
  }

  /**
   * Busca LID por JID (apenas versão original)
   */
  async findLidByJid(instanceId: number, jid: string): Promise<string | null> {
    try {
      return await ContactMappingService.findLidByJid(instanceId, jid);
    } catch (error) {
      logger.error('Erro no findLidByJid:', error);
      throw error;
    }
  }

  /**
   * Obtém estatísticas do cache (apenas versão otimizada)
   */
  async getCacheStats(): Promise<any> {
    if (this.useOptimized && this.cacheInitialized) {
      return await ContactMappingCacheService.getCacheStats();
    }
    return { message: 'Cache não disponível - usando versão original' };
  }

  /**
   * Limpa o cache (apenas versão otimizada)
   */
  async clearCache(): Promise<void> {
    if (this.useOptimized && this.cacheInitialized) {
      await ContactMappingCacheService.clearCache();
    }
  }

  /**
   * Pré-carrega mapeamentos frequentes (apenas versão otimizada)
   */
  async preloadFrequentMappings(instanceId: number): Promise<void> {
    if (this.useOptimized && this.cacheInitialized) {
      await ContactMappingServiceOptimized.preloadFrequentMappings(instanceId);
    }
  }

  /**
   * Verifica se está usando versão otimizada
   */
  isUsingOptimized(): boolean {
    return this.useOptimized && this.cacheInitialized;
  }

  /**
   * Força uso da versão otimizada (para testes)
   */
  async enableOptimized(): Promise<void> {
    this.useOptimized = true;
    await this.initializeCache();
  }

  /**
   * Força uso da versão original (para fallback)
   */
  disableOptimized(): void {
    this.useOptimized = false;
    this.cacheInitialized = false;
  }
}

// Instância singleton
export const contactMappingService = new ContactMappingServiceIntegration();
export { ContactMappingServiceIntegration };