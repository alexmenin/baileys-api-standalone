import { Request, Response, NextFunction } from 'express';
import Redis from 'ioredis';
import { REDIS_URI_CONNECTION } from '../config/redis';
import AppError from '../errors/AppError';

// Configuração do Redis para rate limiting
const redis = new Redis(REDIS_URI_CONNECTION, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: false,
  lazyConnect: true
});

// Configurações do rate limiter baseadas no .env
const RATE_LIMIT_CONFIG = {
  MAX_REQUESTS: parseInt(process.env.REDIS_OPT_LIMITER_MAX || '1'),
  WINDOW_MS: parseInt(process.env.REGIS_OPT_LIMITER_DURATION || '3000'),
  KEY_PREFIX: 'rate_limit:'
};

/**
 * Middleware de rate limiting usando Redis
 * Limita o número de requisições por IP em uma janela de tempo
 */
export const rateLimiter = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clientIp = req.ip || req.connection.remoteAddress || 'unknown';
    const key = `${RATE_LIMIT_CONFIG.KEY_PREFIX}${clientIp}`;
    
    // Verificar número atual de requisições
    const current = await redis.get(key);
    const requests = current ? parseInt(current) : 0;
    
    if (requests >= RATE_LIMIT_CONFIG.MAX_REQUESTS) {
      throw new AppError('Muitas requisições. Tente novamente em alguns segundos.', 429);
    }
    
    // Incrementar contador
    const pipeline = redis.pipeline();
    pipeline.incr(key);
    
    // Definir expiração apenas na primeira requisição
    if (requests === 0) {
      pipeline.pexpire(key, RATE_LIMIT_CONFIG.WINDOW_MS);
    }
    
    await pipeline.exec();
    
    // Adicionar headers informativos
    res.setHeader('X-RateLimit-Limit', RATE_LIMIT_CONFIG.MAX_REQUESTS);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, RATE_LIMIT_CONFIG.MAX_REQUESTS - requests - 1));
    res.setHeader('X-RateLimit-Reset', new Date(Date.now() + RATE_LIMIT_CONFIG.WINDOW_MS).toISOString());
    
    next();
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    console.error('Rate limiter error:', error);
    // Em caso de erro no Redis, permitir a requisição
    next();
  }
};

/**
 * Rate limiter específico para endpoints críticos (QR code, conexão)
 * Mais restritivo que o rate limiter geral
 */
export const strictRateLimiter = async (req: Request, res: Response, next: NextFunction) => {
  try {
    const clientIp = req.ip || req.connection.remoteAddress || 'unknown';
    const endpoint = req.route?.path || req.path;
    const key = `${RATE_LIMIT_CONFIG.KEY_PREFIX}strict:${clientIp}:${endpoint}`;
    
    // Configuração mais restritiva para endpoints críticos
    const STRICT_MAX = 1; // Apenas 1 requisição
    const STRICT_WINDOW = 10000; // 10 segundos
    
    const current = await redis.get(key);
    const requests = current ? parseInt(current) : 0;
    
    if (requests >= STRICT_MAX) {
      throw new AppError('Limite de requisições excedido para este endpoint. Aguarde 10 segundos.', 429);
    }
    
    // Incrementar e definir expiração
    await redis.setex(key, Math.ceil(STRICT_WINDOW / 1000), (requests + 1).toString());
    
    res.setHeader('X-RateLimit-Limit', STRICT_MAX);
    res.setHeader('X-RateLimit-Remaining', Math.max(0, STRICT_MAX - requests - 1));
    res.setHeader('X-RateLimit-Reset', new Date(Date.now() + STRICT_WINDOW).toISOString());
    
    next();
  } catch (error) {
    if (error instanceof AppError) {
      throw error;
    }
    console.error('Strict rate limiter error:', error);
    // Em caso de erro no Redis, permitir a requisição
    next();
  }
};

export default rateLimiter;