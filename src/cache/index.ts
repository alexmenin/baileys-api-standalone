export { ICache } from './ICache';
export { LocalCache } from './LocalCache';
export { CacheEngine } from './CacheEngine';
export { CacheService } from './CacheService';

// Instâncias globais de cache
import { CacheEngine } from './CacheEngine';
import { CacheService } from './CacheService';

// Cache principal para instâncias
export const instanceCache = new CacheService(
  new CacheEngine('instance', {
    enabled: process.env.CACHE_ENABLED !== 'false',
    ttl: parseInt(process.env.CACHE_TTL || '86400')
  }).getEngine()
);

// Cache para Baileys (mensagens, contatos, etc.)
export const baileysCache = new CacheService(
  new CacheEngine('baileys', {
    enabled: process.env.CACHE_ENABLED !== 'false',
    ttl: parseInt(process.env.CACHE_TTL || '86400')
  }).getEngine()
);

// Cache para webhooks
export const webhookCache = new CacheService(
  new CacheEngine('webhook', {
    enabled: process.env.CACHE_ENABLED !== 'false',
    ttl: parseInt(process.env.WEBHOOK_CACHE_TTL || '3600')
  }).getEngine()
);