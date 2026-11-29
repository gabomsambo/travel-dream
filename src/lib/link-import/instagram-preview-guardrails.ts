import { randomUUID } from 'crypto';
import { Redis } from '@upstash/redis';
import type { LinkDetails, LinkKind, LinkProviderReason } from '@/types/link-import';

const POSITIVE_CACHE_MS = 7 * 24 * 60 * 60 * 1000;
const GONE_CACHE_MS = 24 * 60 * 60 * 1000;
const TRANSIENT_CACHE_MS = 15 * 60 * 1000;
const THROTTLE_MS = 10_000;
const BREAKER_INITIAL_MS = 15 * 60 * 1000;
const BREAKER_MAX_MS = 6 * 60 * 60 * 1000;
const LOGIN_WALL_WINDOW_MS = 15 * 60 * 1000;
export const INSTAGRAM_PREVIEW_LOGIN_WALL_LIMIT = 3;
const PREFIX = 'instagram:preview:v1';

export interface InstagramPreviewCacheEntry {
  reason?: LinkProviderReason;
  details?: LinkDetails;
}

export interface InstagramShareCacheEntry {
  reason?: LinkProviderReason;
  kind?: LinkKind;
  postId?: string;
}

export interface InstagramPreviewRedisClient {
  get<TData = unknown>(key: string): Promise<TData | null>;
  set(key: string, value: unknown, options?: { ex?: number; px?: number; nx?: boolean }): Promise<unknown>;
  del(...keys: string[]): Promise<number>;
  eval(script: string, keys: string[], args: string[]): Promise<unknown>;
}

export interface InstagramPreviewGuardrails {
  getCache(postId: string): Promise<InstagramPreviewCacheEntry | undefined>;
  setCache(postId: string, entry: InstagramPreviewCacheEntry, ttlMs: number): Promise<void>;
  getShareCache(shareToken: string): Promise<InstagramShareCacheEntry | undefined>;
  setShareCache(shareToken: string, entry: InstagramShareCacheEntry, ttlMs: number): Promise<void>;
  isBreakerOpen(): Promise<boolean>;
  openBreaker(): Promise<number>;
  clearBreaker(): Promise<void>;
  recordLoginWall(postId: string): Promise<number>;
  reserveRequestSlot(): Promise<string | null>;
  releaseRequestSlot(token: string): Promise<void>;
}

/** Instagram-specific Redis keys keep its limits independent of TikTok. */
export function createInstagramPreviewGuardrails(
  redis: InstagramPreviewRedisClient,
  now: () => number = Date.now,
): InstagramPreviewGuardrails {
  return {
    async getCache(postId) {
      const entry = await redis.get<InstagramPreviewCacheEntry>(`${PREFIX}:${postId}`);
      return entry ?? undefined;
    },
    async setCache(postId, entry, ttlMs) {
      await redis.set(`${PREFIX}:${postId}`, entry, { ex: Math.max(1, Math.ceil(ttlMs / 1000)) });
    },
    async getShareCache(shareToken) {
      const entry = await redis.get<InstagramShareCacheEntry>(`${PREFIX}:share:${shareToken}`);
      return entry ?? undefined;
    },
    async setShareCache(shareToken, entry, ttlMs) {
      await redis.set(`${PREFIX}:share:${shareToken}`, entry, { ex: Math.max(1, Math.ceil(ttlMs / 1000)) });
    },
    async isBreakerOpen() {
      const openUntil = await redis.get<number>(`${PREFIX}:breaker:until`);
      return typeof openUntil === 'number' && openUntil > now();
    },
    async openBreaker() {
      const priorLevel = await redis.get<number>(`${PREFIX}:breaker:level`);
      const level = Math.min(6, Math.max(1, (typeof priorLevel === 'number' ? priorLevel : 0) + 1));
      const duration = Math.min(BREAKER_INITIAL_MS * (2 ** (level - 1)), BREAKER_MAX_MS);
      await redis.set(`${PREFIX}:breaker:level`, level, { ex: Math.ceil(BREAKER_MAX_MS / 1000) });
      await redis.set(`${PREFIX}:breaker:until`, now() + duration, { ex: Math.ceil(duration / 1000) });
      return duration;
    },
    async clearBreaker() {
      await redis.del(`${PREFIX}:breaker:until`, `${PREFIX}:breaker:level`, `${PREFIX}:login-walls`);
    },
    async recordLoginWall(postId) {
      const count = await redis.eval(
        "redis.call('SADD', KEYS[1], ARGV[1]); redis.call('PEXPIRE', KEYS[1], ARGV[2]); return redis.call('SCARD', KEYS[1])",
        [`${PREFIX}:login-walls`],
        [postId, String(LOGIN_WALL_WINDOW_MS)],
      );
      return typeof count === 'number' ? count : Number(count) || 0;
    },
    async reserveRequestSlot() {
      const token = `${now()}:${randomUUID()}`;
      const acquired = await redis.set(`${PREFIX}:global-slot`, token, { nx: true, px: THROTTLE_MS });
      return acquired === 'OK' ? token : null;
    },
    async releaseRequestSlot(token) {
      await redis.eval(
        "if redis.call('GET', KEYS[1]) == ARGV[1] then return redis.call('DEL', KEYS[1]) else return 0 end",
        [`${PREFIX}:global-slot`],
        [token],
      );
    },
  };
}

let redisClient: Redis | null | undefined;
let guardrails: InstagramPreviewGuardrails | undefined;

/** Missing Upstash configuration fails closed; the reader never skips its limits. */
export function getInstagramPreviewGuardrails(): InstagramPreviewGuardrails | null {
  if (!redisClient) {
    const url = process.env.UPSTASH_REDIS_REST_URL;
    const token = process.env.UPSTASH_REDIS_REST_TOKEN;
    if (!url || !token) {
      redisClient = null;
      return null;
    }
    try {
      redisClient = new Redis({ url, token });
    } catch {
      redisClient = null;
      return null;
    }
  }
  if (!redisClient) return null;
  guardrails ??= createInstagramPreviewGuardrails(redisClient);
  return guardrails;
}

export const INSTAGRAM_PREVIEW_CACHE_TTLS = {
  positive: POSITIVE_CACHE_MS,
  gone: GONE_CACHE_MS,
  transient: TRANSIENT_CACHE_MS,
  throttle: THROTTLE_MS,
  breakerInitial: BREAKER_INITIAL_MS,
  breakerMax: BREAKER_MAX_MS,
} as const;
