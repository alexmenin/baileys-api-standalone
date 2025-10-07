import { ICache } from './ICache';
import { logger } from '../utils/logger';
import { BufferJSON } from '@itsukichan/baileys';
import NodeCache from 'node-cache';

export class LocalCache implements ICache {
  private ttl: number;
  static localCache = new NodeCache();

  constructor(
    private readonly module: string,
    ttl: number = 86400 // 24 horas por padrão
  ) {
    this.ttl = ttl;
    logger.info(`LocalCache initialized for ${module}`);
  }

  async get(key: string): Promise<any> {
    return LocalCache.localCache.get(this.buildKey(key));
  }

  async set(key: string, value: any, ttl?: number) {
    return LocalCache.localCache.set(this.buildKey(key), value, ttl || this.ttl);
  }

  async has(key: string) {
    return LocalCache.localCache.has(this.buildKey(key));
  }

  async delete(key: string | string[]) {
    if (Array.isArray(key)) {
      return LocalCache.localCache.del(key.map(k => this.buildKey(k)));
    }
    return LocalCache.localCache.del(this.buildKey(key));
  }

  async deleteAll(appendCriteria?: string) {
    const keys = await this.keys(appendCriteria);
    if (!keys?.length) {
      return 0;
    }
    return LocalCache.localCache.del(keys);
  }

  async keys(appendCriteria?: string) {
    const filter = `${this.buildKey('')}${appendCriteria ? `${appendCriteria}:` : ''}`;
    return LocalCache.localCache.keys().filter((key) => key.substring(0, filter.length) === filter);
  }

  buildKey(key: string) {
    return `${this.module}:${key}`;
  }

  async hGet(key: string, field: string) {
    try {
      const data = LocalCache.localCache.get(this.buildKey(key)) as Record<string, any>;
      
      if (data && field in data) {
        return JSON.parse(data[field], BufferJSON.reviver);
      }
      
      return null;
    } catch (error) {
      logger.error('Error in hGet:', error);
      return null;
    }
  }

  async hSet(key: string, field: string, value: any) {
    try {
      const json = JSON.stringify(value, BufferJSON.replacer);
      
      let hash = LocalCache.localCache.get(this.buildKey(key)) as Record<string, any>;
      
      if (!hash) {
        hash = {};
      }
      
      hash[field] = json;
      LocalCache.localCache.set(this.buildKey(key), hash);
    } catch (error) {
      logger.error('Error in hSet:', error);
    }
  }

  async hDelete(key: string, field: string) {
    try {
      const data = LocalCache.localCache.get(this.buildKey(key)) as Record<string, any>;
      
      if (data && field in data) {
        delete data[field];
        LocalCache.localCache.set(this.buildKey(key), data);
        return 1;
      }
      
      return 0;
    } catch (error) {
      logger.error('Error in hDelete:', error);
      return 0;
    }
  }
}