import { REDIS_URI_CONNECTION } from "../config/redis";
import * as crypto from "crypto";
import Redis from "ioredis";

// Configuração do Redis com as credenciais fornecidas
const redis = new Redis(REDIS_URI_CONNECTION, {
  maxRetriesPerRequest: 3,
  enableReadyCheck: false,
  lazyConnect: true
});

// Event handlers para monitoramento
redis.on('error', (err) => {
  console.error('Redis connection error:', err);
});

redis.on('connect', () => {
  console.log('Redis connected successfully');
});

function encryptParams(params: any) {
  const str = JSON.stringify(params);
  return crypto.createHash("sha256").update(str).digest("base64");
}

export async function setFromParams(
  key: string,
  params: any,
  value: string,
  option?: string,
  optionValue?: string | number
): Promise<string> {
  const finalKey = `${key}:${encryptParams(params)}`;
  if (option !== undefined && optionValue !== undefined) {
    return await set(finalKey, value, option, optionValue);
  }
  return await set(finalKey, value);
}

export async function getFromParams(key: string, params: any): Promise<string | null> {
  const finalKey = `${key}:${encryptParams(params)}`;
  return await get(finalKey);
}

export async function delFromParams(key: string, params: any): Promise<number> {
  const finalKey = `${key}:${encryptParams(params)}`;
  return await del(finalKey);
}

export async function set(
  key: string,
  value: string,
  option?: string,
  optionValue?: string | number
): Promise<string> {
  try {
    if (option === 'EX' && typeof optionValue === 'number') {
      const result = await redis.setex(key, optionValue, value);
      return (result as string) || 'OK';
    } else if (option === 'PX' && typeof optionValue === 'number') {
      const result = await redis.psetex(key, optionValue, value);
      return (result as string) || 'OK';
    }
    const result = await redis.set(key, value);
    return (result as string) || 'OK';
  } catch (err) {
    console.error(`Error setting key ${key}:`, err);
    throw err;
  }
}

export async function get(key: string): Promise<string | null> {
  try {
    return await redis.get(key);
  } catch (err) {
    console.error(`Error retrieving key ${key}:`, err);
    return null;
  }
}

export async function getKeys(pattern: string): Promise<string[]> {
  try {
    return await redis.keys(pattern);
  } catch (err) {
    console.error(`Error retrieving keys with pattern ${pattern}:`, err);
    return [];
  }
}

export async function del(key: string): Promise<number> {
  try {
    return await redis.del(key);
  } catch (err) {
    console.error(`Error deleting key ${key}:`, err);
    return 0;
  }
}

export async function delFromPattern(pattern: string) {
  const all = await getKeys(pattern);
  if (all && Array.isArray(all)) {
    for (let item of all) {
      await del(item);
    }
  }
}

export const cacheLayer = {
  set,
  setFromParams,
  get,
  getFromParams,
  getKeys,
  del,
  delFromParams,
  delFromPattern
};