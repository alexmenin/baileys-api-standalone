import { ICache } from './ICache';
import { LocalCache } from './LocalCache';
import { logger } from '../utils/logger';

export class CacheEngine {
  private engine: ICache;

  constructor(
    private readonly module: string,
    private readonly config?: {
      enabled: boolean;
      ttl?: number;
    }
  ) {
    // Por enquanto, apenas LocalCache está implementado
    // No futuro, pode ser expandido para Redis
    const cacheConfig = config || { enabled: true, ttl: 86400 };
    
    if (cacheConfig.enabled) {
      logger.info(`LocalCache initialized for ${module}`);
      this.engine = new LocalCache(module, cacheConfig.ttl);
    } else {
      logger.info(`Cache disabled for ${module}`);
      this.engine = null;
    }
  }

  public getEngine(): ICache | null {
    return this.engine;
  }

  public isEnabled(): boolean {
    return this.engine !== null;
  }
}