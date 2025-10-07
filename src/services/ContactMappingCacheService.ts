import * as Redis from 'ioredis';
import { logger } from '../utils/logger';
import { ContactMapping } from '../models';
import { Op } from 'sequelize';

interface CachedMapping {
  id: number;
  instanceId: number;
  jid: string | null;
  lid: string | null;
  name: string | null;
  notify: string | null;
  verifiedName: string | null;
  imgUrl: string | null;
  status: string | null;
  lastSeen: Date | null;
  isActive: boolean;
  createdAt: Date;
  updatedAt: Date;
}

class ContactMappingCacheService {
  private static client: Redis.Redis;
  private static isConnected = false;
  private static readonly CACHE_TTL = 3600; // 1 hora
  private static readonly CACHE_PREFIX = 'contact_mapping:';
  private static readonly BATCH_CACHE_PREFIX = 'contact_batch:';

  /**
   * Inicializa conexão Redis
   */
  static async initialize(): Promise<void> {
    try {
      if (this.isConnected) return;

      const redisUri = process.env.REDIS_URI || 'redis://:15995123@localhost:6379';
      
      this.client = new Redis.default(redisUri, {
        connectTimeout: 5000,
        lazyConnect: true,
        db: 1, // Usar database separado para cache
        maxRetriesPerRequest: 3
      });

      this.client.on('error', (err) => {
        logger.error('[ContactMappingCache] Redis error:', err);
        this.isConnected = false;
      });

      this.client.on('connect', () => {
        logger.info('[ContactMappingCache] Redis connected');
        this.isConnected = true;
      });

      this.client.on('disconnect', () => {
        logger.warn('[ContactMappingCache] Redis disconnected');
        this.isConnected = false;
      });

      await this.client.connect();
      logger.info('[ContactMappingCache] Cache service initialized');
    } catch (error) {
      logger.error('[ContactMappingCache] Failed to initialize Redis:', error);
      this.isConnected = false;
    }
  }

  /**
   * Gera chave de cache para mapeamento
   */
  private static getCacheKey(instanceId: number, identifier: string): string {
    return `${this.CACHE_PREFIX}${instanceId}:${identifier}`;
  }

  /**
   * Gera chave de cache para lote de contatos
   */
  private static getBatchCacheKey(instanceId: number, identifiers: string[]): string {
    const sortedIds = identifiers.sort().join(',');
    return `${this.BATCH_CACHE_PREFIX}${instanceId}:${Buffer.from(sortedIds).toString('base64')}`;
  }

  /**
   * Busca mapeamento no cache
   */
  static async getMapping(instanceId: number, identifier: string): Promise<CachedMapping | null> {
    try {
      if (!this.isConnected) {
        await this.initialize();
        if (!this.isConnected) return null;
      }

      const cacheKey = this.getCacheKey(instanceId, identifier);
      const cached = await this.client.get(cacheKey);
      
      if (cached) {
        const mapping = JSON.parse(cached) as CachedMapping;
        logger.debug(`[ContactMappingCache] Cache hit for ${identifier}`);
        return mapping;
      }

      logger.debug(`[ContactMappingCache] Cache miss for ${identifier}`);
      return null;
    } catch (error) {
      logger.error(`[ContactMappingCache] Error getting mapping for ${identifier}:`, error);
      return null;
    }
  }

  /**
   * Armazena mapeamento no cache
   */
  static async setMapping(instanceId: number, identifier: string, mapping: CachedMapping): Promise<void> {
    try {
      if (!this.isConnected) {
        await this.initialize();
        if (!this.isConnected) return;
      }

      const cacheKey = this.getCacheKey(instanceId, identifier);
      const serialized = JSON.stringify(mapping);
      
      await this.client.setex(cacheKey, this.CACHE_TTL, serialized);
      
      // Se o mapeamento tem tanto JID quanto LID, cachear ambos
      if (mapping.jid && mapping.lid && mapping.jid !== identifier) {
        const jidCacheKey = this.getCacheKey(instanceId, mapping.jid);
        await this.client.setex(jidCacheKey, this.CACHE_TTL, serialized);
      }
      if (mapping.lid && mapping.jid && mapping.lid !== identifier) {
        const lidCacheKey = this.getCacheKey(instanceId, mapping.lid);
        await this.client.setex(lidCacheKey, this.CACHE_TTL, serialized);
      }

      logger.debug(`[ContactMappingCache] Cached mapping for ${identifier}`);
    } catch (error) {
      logger.error(`[ContactMappingCache] Error setting mapping for ${identifier}:`, error);
    }
  }

  /**
   * Busca múltiplos mapeamentos em lote (otimizado)
   */
  static async getMappingsBatch(instanceId: number, identifiers: string[]): Promise<Map<string, CachedMapping>> {
    const results = new Map<string, CachedMapping>();
    
    try {
      if (!this.isConnected) {
        await this.initialize();
        if (!this.isConnected) return results;
      }

      // Buscar em lote usando pipeline
      const pipeline = this.client.multi();
      const cacheKeys = identifiers.map(id => this.getCacheKey(instanceId, id));
      
      cacheKeys.forEach(key => pipeline.get(key));
      const cachedResults = await pipeline.exec();

      if (cachedResults) {
        cachedResults.forEach((result, index) => {
          if (result && typeof result === 'string') {
            try {
              const mapping = JSON.parse(result) as CachedMapping;
              results.set(identifiers[index], mapping);
            } catch (parseError) {
              logger.error(`[ContactMappingCache] Error parsing cached mapping for ${identifiers[index]}:`, parseError);
            }
          }
        });
      }

      logger.debug(`[ContactMappingCache] Batch cache: ${results.size}/${identifiers.length} hits`);
    } catch (error) {
      logger.error('[ContactMappingCache] Error in batch get:', error);
    }

    return results;
  }

  /**
   * Armazena múltiplos mapeamentos em lote
   */
  static async setMappingsBatch(instanceId: number, mappings: Map<string, CachedMapping>): Promise<void> {
    try {
      if (!this.isConnected) {
        await this.initialize();
        if (!this.isConnected) return;
      }

      const pipeline = this.client.multi();
      
      mappings.forEach((mapping, identifier) => {
        const cacheKey = this.getCacheKey(instanceId, identifier);
        const serialized = JSON.stringify(mapping);
        pipeline.setex(cacheKey, this.CACHE_TTL, serialized);
        
        // Cachear também por JID e LID se diferentes
        if (mapping.jid && mapping.jid !== identifier) {
          const jidKey = this.getCacheKey(instanceId, mapping.jid);
          pipeline.setex(jidKey, this.CACHE_TTL, serialized);
        }
        if (mapping.lid && mapping.lid !== identifier) {
          const lidKey = this.getCacheKey(instanceId, mapping.lid);
          pipeline.setex(lidKey, this.CACHE_TTL, serialized);
        }
      });

      await pipeline.exec();
      logger.debug(`[ContactMappingCache] Batch cached ${mappings.size} mappings`);
    } catch (error) {
      logger.error('[ContactMappingCache] Error in batch set:', error);
    }
  }

  /**
   * Remove mapeamento do cache
   */
  static async removeMapping(instanceId: number, identifier: string): Promise<void> {
    try {
      if (!this.isConnected) return;

      // Buscar o mapeamento primeiro para remover todas as chaves relacionadas
      const mapping = await this.getMapping(instanceId, identifier);
      
      const keysToRemove = [this.getCacheKey(instanceId, identifier)];
      
      if (mapping) {
        if (mapping.jid && mapping.jid !== identifier) {
          keysToRemove.push(this.getCacheKey(instanceId, mapping.jid));
        }
        if (mapping.lid && mapping.lid !== identifier) {
          keysToRemove.push(this.getCacheKey(instanceId, mapping.lid));
        }
      }

      await this.client.del(keysToRemove);
      logger.debug(`[ContactMappingCache] Removed ${keysToRemove.length} cache keys for ${identifier}`);
    } catch (error) {
      logger.error(`[ContactMappingCache] Error removing mapping for ${identifier}:`, error);
    }
  }

  /**
   * Limpa todo o cache de mapeamentos
   */
  static async clearCache(): Promise<void> {
    try {
      if (!this.isConnected) return;

      const pattern = `${this.CACHE_PREFIX}*`;
      const keys = await this.client.keys(pattern);
      
      if (keys.length > 0) {
        await this.client.del(keys);
        logger.info(`[ContactMappingCache] Cleared ${keys.length} cache entries`);
      }
    } catch (error) {
      logger.error('[ContactMappingCache] Error clearing cache:', error);
    }
  }

  /**
   * Busca mapeamento com fallback para banco de dados
   */
  static async findByJidOrLidCached(instanceId: number, identifier: string): Promise<any | null> {
    try {
      // Primeiro tentar cache
      const cached = await this.getMapping(instanceId, identifier);
      if (cached) {
        // Converter para instância do modelo
        return ContactMapping.build(cached);
      }

      // Fallback para banco de dados
      const dbMapping = await ContactMapping.findByJidOrLid(instanceId, identifier);
      if (dbMapping) {
        // Cachear resultado do banco
        await this.setMapping(instanceId, identifier, dbMapping.toJSON() as CachedMapping);
      }

      return dbMapping;
    } catch (error) {
      logger.error(`[ContactMappingCache] Error in findByJidOrLidCached for ${identifier}:`, error);
      // Em caso de erro, tentar banco direto
      return ContactMapping.findByJidOrLid(instanceId, identifier);
    }
  }

  /**
   * Busca múltiplos mapeamentos com cache otimizado
   */
  static async findMultipleCached(instanceId: number, identifiers: string[]): Promise<Map<string, any>> {
    const results = new Map<string, any>();
    
    try {
      // Buscar em cache primeiro
      const cached = await this.getMappingsBatch(instanceId, identifiers);
      const uncachedIds: string[] = [];

      // Separar IDs que não estão em cache
      identifiers.forEach(id => {
        const cachedMapping = cached.get(id);
        if (cachedMapping) {
          results.set(id, ContactMapping.build(cachedMapping));
        } else {
          uncachedIds.push(id);
        }
      });

      // Buscar IDs não cacheados no banco
      if (uncachedIds.length > 0) {
        const dbMappings = await ContactMapping.findAll({
          where: {
            instanceId,
            isActive: true,
            [Op.or]: uncachedIds.map(id => ({
              [Op.or]: [
                { jid: id },
                { lid: id }
              ]
            }))
          }
        });

        // Processar resultados do banco e cachear
        const mappingsToCache = new Map<string, CachedMapping>();
        
        dbMappings.forEach(mapping => {
          const mappingJson = mapping.toJSON() as CachedMapping;
          
          // Adicionar aos resultados para todos os IDs que correspondem
          uncachedIds.forEach(id => {
            if (mapping.jid === id || mapping.lid === id) {
              results.set(id, mapping);
              mappingsToCache.set(id, mappingJson);
            }
          });
        });

        // Cachear em lote
        if (mappingsToCache.size > 0) {
          await this.setMappingsBatch(instanceId, mappingsToCache);
        }
      }

      logger.debug(`[ContactMappingCache] findMultipleCached: ${results.size}/${identifiers.length} found`);
    } catch (error) {
      logger.error('[ContactMappingCache] Error in findMultipleCached:', error);
    }

    return results;
  }

  /**
   * Invalida cache quando mapeamento é atualizado
   */
  static async invalidateMapping(instanceId: number, jid?: string, lid?: string): Promise<void> {
    try {
      const identifiersToRemove: string[] = [];
      
      if (jid) identifiersToRemove.push(jid);
      if (lid) identifiersToRemove.push(lid);

      for (const identifier of identifiersToRemove) {
        await this.removeMapping(instanceId, identifier);
      }
    } catch (error) {
      logger.error('[ContactMappingCache] Error invalidating mapping:', error);
    }
  }

  /**
   * Estatísticas do cache
   */
  static async getCacheStats(): Promise<{ keys: number; memory: string }> {
    try {
      if (!this.isConnected) return { keys: 0, memory: '0B' };

      const info = await this.client.info('memory');
      const keys = await this.client.dbsize();
      
      const memoryMatch = info.match(/used_memory_human:([^\r\n]+)/);
      const memory = memoryMatch ? memoryMatch[1].trim() : '0B';

      return { keys, memory };
    } catch (error) {
      logger.error('[ContactMappingCache] Error getting cache stats:', error);
      return { keys: 0, memory: '0B' };
    }
  }
}

export default ContactMappingCacheService;