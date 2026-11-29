import 'server-only';
import { createHash } from 'node:crypto';
import { Redis } from '@upstash/redis';

let redisClient: Redis | null = null;

export interface JsonCacheRedis {
  get<T>(key: string): Promise<T | null>;
  set(key: string, value: unknown, options: { ex: number }): Promise<unknown>;
}

function getRedis(): Redis | null {
  if (redisClient) return redisClient;
  try {
    redisClient = Redis.fromEnv();
    return redisClient;
  } catch {
    return null;
  }
}

export function cacheKey(namespace: string, input: string): string {
  const digest = createHash('sha256').update(input).digest('hex');
  return `app-cache:v1:${namespace}:${digest}`;
}

/** Shared Redis cache; cache outages degrade to the guarded upstream request. */
export async function getOrLoadCachedJson<T>(
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  shouldCache?: (value: T) => boolean,
): Promise<T> {
  const redis = getRedis();
  return getOrLoadWithRedis(redis, key, ttlSeconds, load, shouldCache);
}

export async function getOrLoadWithRedis<T>(
  redis: JsonCacheRedis | null,
  key: string,
  ttlSeconds: number,
  load: () => Promise<T>,
  shouldCache?: (value: T) => boolean,
): Promise<T> {
  if (redis) {
    try {
      const cached = await redis.get<T>(key);
      if (cached !== null && cached !== undefined) return cached;
    } catch {
      // The spend guard still bounds a cache miss when Redis cache reads fail.
    }
  }
  const value = await load();
  if (redis && (!shouldCache || shouldCache(value))) {
    try {
      await redis.set(key, value, { ex: ttlSeconds });
    } catch {
      // A cache write failure must not discard a successful provider response.
    }
  }
  return value;
}
