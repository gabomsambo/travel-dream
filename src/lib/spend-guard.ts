import 'server-only';
import { createHash } from 'node:crypto';
import { Redis } from '@upstash/redis';

export const SPEND_PROVIDERS = [
  'gemini-vision',
  'gemini-text',
  'places-autocomplete',
  'places-details',
  'places-geocode',
  'places-search',
  'places-photo',
  'openai',
  'anthropic',
  'blob-bytes',
  'blob-uploads',
] as const;

export type SpendProvider = (typeof SPEND_PROVIDERS)[number];

/** Raised when a paid operation cannot be safely reserved. */
export class SpendLimitError extends Error {
  readonly code: 'limit' | 'unavailable';

  constructor(code: 'limit' | 'unavailable', provider: SpendProvider) {
    super(code === 'limit'
      ? `Daily spend limit reached for ${provider}`
      : 'Spend protection is temporarily unavailable');
    this.name = 'SpendLimitError';
    this.code = code;
  }
}

export interface SpendRedis {
  eval<T = unknown>(script: string, keys: string[], args: string[]): Promise<T>;
}

export interface SpendLimits {
  global: number;
  user: number;
}

// Values are deliberately above normal single-captain use while still putting
// a hard bound on a public app. Override each with the matching env variable.
const DEFAULT_LIMITS: Record<SpendProvider, SpendLimits> = {
  'gemini-vision': { global: 250, user: 50 },
  'gemini-text': { global: 500, user: 100 },
  'places-autocomplete': { global: 1500, user: 300 },
  'places-details': { global: 1000, user: 200 },
  'places-geocode': { global: 1000, user: 200 },
  'places-search': { global: 300, user: 60 },
  'places-photo': { global: 1000, user: 200 },
  openai: { global: 100, user: 20 },
  anthropic: { global: 100, user: 20 },
  // Blob token issuance reserves the full allowed 10 MiB, not client metadata.
  // Supports a 500-image batch at the 10 MiB token maximum while bounding abuse.
  'blob-bytes': { global: 10 * 1024 * 1024 * 1024, user: 5 * 1024 * 1024 * 1024 },
  // One count is reserved for each client upload token; max-size byte reservations
  // remain separately bounded by `blob-bytes`.
  'blob-uploads': { global: 10_000, user: 500 },
};

export const RESERVE_SCRIPT = `
local globalCurrent = tonumber(redis.call('GET', KEYS[1]) or '0')
local userCurrent = tonumber(redis.call('GET', KEYS[2]) or '0')
local amount = tonumber(ARGV[1])
local globalLimit = tonumber(ARGV[2])
local userLimit = tonumber(ARGV[3])
local ttl = tonumber(ARGV[4])
if globalCurrent + amount > globalLimit or userCurrent + amount > userLimit then
  return {0, globalCurrent, userCurrent, 0, 0}
end
local globalNext = redis.call('INCRBY', KEYS[1], amount)
local userNext = redis.call('INCRBY', KEYS[2], amount)
if globalNext == amount then redis.call('EXPIRE', KEYS[1], ttl) end
if userNext == amount then redis.call('EXPIRE', KEYS[2], ttl) end
local globalWarn = 0
local userWarn = 0
if globalNext >= math.ceil(globalLimit * 0.8) and globalCurrent < math.ceil(globalLimit * 0.8) then globalWarn = 1 end
if userNext >= math.ceil(userLimit * 0.8) and userCurrent < math.ceil(userLimit * 0.8) then userWarn = 1 end
return {1, globalNext, userNext, globalWarn, userWarn}
`;

let redisClient: Redis | null = null;

function getRedis(): Redis {
  if (!redisClient) redisClient = Redis.fromEnv();
  return redisClient;
}

function positiveInteger(value: string | undefined, fallback: number): number {
  if (!value || !/^\d+$/.test(value)) return fallback;
  const parsed = Number(value);
  return Number.isSafeInteger(parsed) && parsed > 0 ? parsed : fallback;
}

export function getSpendLimits(provider: SpendProvider): SpendLimits {
  const envKey = provider.toUpperCase().replace(/-/g, '_');
  const defaults = DEFAULT_LIMITS[provider];
  return {
    global: positiveInteger(process.env[`SPEND_${envKey}_GLOBAL_DAILY`], defaults.global),
    user: positiveInteger(process.env[`SPEND_${envKey}_USER_DAILY`], defaults.user),
  };
}

function safeUserKey(userId: string): string {
  return createHash('sha256').update(userId).digest('hex');
}

function utcDayAndTtl(now = new Date()): { day: string; ttl: number } {
  const day = now.toISOString().slice(0, 10);
  const tomorrow = new Date(`${day}T00:00:00.000Z`);
  tomorrow.setUTCDate(tomorrow.getUTCDate() + 1);
  return { day, ttl: Math.ceil((tomorrow.getTime() - now.getTime()) / 1000) + 60 };
}

export async function reserveSpendWithRedis(
  redis: SpendRedis,
  provider: SpendProvider,
  userId: string,
  amount = 1,
  limits = getSpendLimits(provider),
  now = new Date(),
): Promise<void> {
  if (!userId || !Number.isSafeInteger(amount) || amount <= 0) {
    throw new SpendLimitError('unavailable', provider);
  }
  const { day, ttl } = utcDayAndTtl(now);
  const root = `spend:v1:${day}:${provider}`;
  const globalKey = `${root}:global`;
  const userKey = `${root}:user:${safeUserKey(userId)}`;
  let result: unknown;
  try {
    result = await redis.eval(RESERVE_SCRIPT, [globalKey, userKey], [
      String(amount), String(limits.global), String(limits.user), String(ttl),
    ]);
  } catch {
    throw new SpendLimitError('unavailable', provider);
  }

  if (!Array.isArray(result) || result.length < 5) {
    throw new SpendLimitError('unavailable', provider);
  }
  const [allowed, , , globalWarning, userWarning] = result.map(Number);
  if (allowed !== 1) throw new SpendLimitError('limit', provider);
  if (globalWarning === 1) console.warn(`[SpendGuard] ${provider} global daily budget reached 80%`);
  if (userWarning === 1) console.warn(`[SpendGuard] ${provider} per-user daily budget reached 80%`);
}

export async function reserveSpend(
  provider: SpendProvider,
  userId: string,
  amount = 1,
): Promise<void> {
  let redis: Redis;
  try {
    redis = getRedis();
  } catch {
    throw new SpendLimitError('unavailable', provider);
  }
  return reserveSpendWithRedis(redis, provider, userId, amount);
}

