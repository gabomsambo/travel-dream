import { Ratelimit } from '@upstash/ratelimit';
import { Redis } from '@upstash/redis';
import { NextRequest, NextResponse } from 'next/server';

export type RateLimitTier =
  | 'strict'
  | 'standard'
  | 'relaxed'
  | AuthRateLimitTier
  | 'photo-search'
  | 'photo-resolve'
  | 'tiktok-page'
  | 'instagram-preview'
  | 'share-link';

/** Auth actions rate-limited in middleware, each with its own buckets. */
export type AuthAction = 'register' | 'resend' | 'verify' | 'login' | 'oauth';
export type AuthRateLimitTier = `auth-${AuthAction}-ip` | `auth-${Exclude<AuthAction, 'oauth'>}-email`;

interface RateLimitConfig {
  requests: number;
  window: `${number} ${'s' | 'm' | 'h' | 'd'}`;
  prefix: string;
}

const RATE_LIMIT_TIERS: Record<RateLimitTier, RateLimitConfig> = {
  // Per-IP buckets are per action and roomy enough for a household signing up
  // together behind one address; the per-email buckets are what stay tight.
  'auth-register-ip': { requests: 20, window: '1 h', prefix: 'rl:auth-register-ip' },
  'auth-resend-ip': { requests: 20, window: '1 h', prefix: 'rl:auth-resend-ip' },
  'auth-verify-ip': { requests: 20, window: '1 h', prefix: 'rl:auth-verify-ip' },
  'auth-login-ip': { requests: 20, window: '1 h', prefix: 'rl:auth-login-ip' },
  'auth-oauth-ip': { requests: 20, window: '1 h', prefix: 'rl:auth-oauth-ip' },
  'auth-register-email': { requests: 5, window: '1 h', prefix: 'rl:auth-register-email' },
  'auth-resend-email': { requests: 5, window: '1 h', prefix: 'rl:auth-resend-email' },
  'auth-verify-email': { requests: 10, window: '1 h', prefix: 'rl:auth-verify-email' },
  'auth-login-email': { requests: 10, window: '1 h', prefix: 'rl:auth-login-email' },
  strict: { requests: 5, window: '1 m', prefix: 'rl:strict' },
  standard: { requests: 30, window: '1 m', prefix: 'rl:std' },
  relaxed: { requests: 100, window: '1 m', prefix: 'rl:rel' },
  'photo-search': { requests: 10, window: '1 m', prefix: 'rl:photo-search' },
  // One call per photo on screen; a library page shows dozens, and the browser
  // caches each redirect for 45 min, so this only clips bursts. The private
  // photo route has the same shape: one request per image, served by the app.
  'photo-resolve': { requests: 600, window: '1 m', prefix: 'rl:photo-resolve' },
  'tiktok-page': { requests: 30, window: '1 d', prefix: 'rl:tiktok-page' },
  'instagram-preview': { requests: 30, window: '1 d', prefix: 'rl:instagram-preview' },
  // Saving from the phone share sheet: one request per tap. Applied per IP in
  // middleware (the Shortcut has no session) and per token owner in the route.
  'share-link': { requests: 30, window: '1 m', prefix: 'rl:share-link' },
};

// Auth endpoints are limited separately, per action, by checkAuthRequestLimit.
const ROUTE_TIERS: Record<string, RateLimitTier> = {
  // These were covered by a blanket '/api/upload' prefix entry alongside the now
  // deleted bare /api/upload route. Listed explicitly so removing that entry did
  // not silently drop them to the default 'relaxed' tier. Order matters:
  // getRouteTier prefix-matches in insertion order.
  '/api/upload/sessions': 'standard',
  '/api/upload/blob-complete': 'standard',
  '/api/google-places': 'standard',
  '/api/review/places': 'standard',
  '/api/inbox/links': 'standard',
  '/api/share/links': 'share-link',
  '/api/photos/search': 'photo-search',
  '/api/photos/resolve': 'photo-resolve',
  '/api/photos/private': 'photo-resolve',
};

export interface RateLimitResult {
  success: boolean;
  limit: number;
  remaining: number;
  reset: number;
}

const ephemeralCache = new Map();

let redis: Redis | null = null;
let rateLimitEnabled = false;

function initializeRedis(): Redis | null {
  const url = process.env.UPSTASH_REDIS_REST_URL;
  const token = process.env.UPSTASH_REDIS_REST_TOKEN;

  if (!url || !token) {
    console.warn('[RateLimit] Redis not configured - rate limiting disabled');
    return null;
  }

  try {
    const client = new Redis({ url, token });
    rateLimitEnabled = true;
    console.log('[RateLimit] Redis initialized successfully');
    return client;
  } catch (error) {
    console.warn('[RateLimit] Redis init failed:', error);
    return null;
  }
}

const limiters = new Map<RateLimitTier, Ratelimit>();

function getLimiter(tier: RateLimitTier): Ratelimit | null {
  if (!rateLimitEnabled && !redis) {
    redis = initializeRedis();
    if (!redis) return null;
  }

  if (!limiters.has(tier)) {
    const config = RATE_LIMIT_TIERS[tier];
    limiters.set(tier, new Ratelimit({
      redis: redis!,
      limiter: Ratelimit.slidingWindow(config.requests, config.window),
      prefix: config.prefix,
      ephemeralCache,
      analytics: true,
    }));
  }

  return limiters.get(tier)!;
}

export function getClientIdentifier(request: Pick<NextRequest, 'headers'>, userId?: string): string {
  if (userId) return `user:${userId}`;

  // This app runs on Vercel, which sets (and overwrites) `x-vercel-forwarded-for`
  // and `x-forwarded-for` on every inbound request. Any other client-IP header
  // (`cf-connecting-ip`, `x-real-ip`, ...) is attacker-controlled here and must
  // not be trusted — trusting one lets a caller mint a fresh identifier per
  // request and bypass every unauthenticated limit.
  const ip =
    request.headers.get('x-vercel-forwarded-for')?.split(',')[0]?.trim() ||
    request.headers.get('x-forwarded-for')?.split(',')[0]?.trim() ||
    'unknown';

  return `ip:${ip}`;
}

export function isBetaTester(userId: string): boolean {
  const betaTesters = process.env.BETA_TESTER_IDS?.split(',').map(id => id.trim()) || [];
  return betaTesters.includes(userId);
}

export async function checkRateLimit(
  identifier: string,
  tier: RateLimitTier
): Promise<RateLimitResult> {
  const limiter = getLimiter(tier);

  if (!limiter) {
    if (tier === 'relaxed') return { success: true, limit: 0, remaining: 0, reset: 0 };
    return {
      success: false,
      limit: RATE_LIMIT_TIERS[tier].requests,
      remaining: 0,
      reset: Date.now() + 60_000,
    };
  }

  try {
    const result = await limiter.limit(identifier);
    return {
      success: result.success,
      limit: result.limit,
      remaining: result.remaining,
      reset: result.reset,
    };
  } catch (error) {
    console.error('[RateLimit] Check failed:', error);
    if (tier === 'relaxed') return { success: true, limit: 0, remaining: 0, reset: 0 };
    return {
      success: false,
      limit: RATE_LIMIT_TIERS[tier].requests,
      remaining: 0,
      reset: Date.now() + 60_000,
    };
  }
}

/** Hash email identifiers before using them as Redis keys. */
export async function getEmailRateLimitIdentifier(email: string): Promise<string> {
  const normalized = email.trim().toLowerCase();
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(normalized));
  const hash = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
  return `email:${hash}`;
}

/** Read the current allowance without consuming a request. */
export async function getRateLimitRemaining(
  identifier: string,
  tier: RateLimitTier
): Promise<number | null> {
  const limiter = getLimiter(tier);
  if (!limiter) return null;

  try {
    const result = await limiter.getRemaining(identifier);
    return result.remaining;
  } catch (error) {
    console.error('[RateLimit] Read-only check failed:', error);
    return null;
  }
}

export function rateLimitResponse(result: RateLimitResult): NextResponse {
  const retryAfter = Math.max(1, Math.ceil((result.reset - Date.now()) / 1000));

  return NextResponse.json(
    {
      error: 'Too many requests',
      message: 'Rate limit exceeded. Please try again later.',
      retryAfter,
    },
    {
      status: 429,
      headers: {
        'X-RateLimit-Limit': result.limit.toString(),
        'X-RateLimit-Remaining': result.remaining.toString(),
        'X-RateLimit-Reset': result.reset.toString(),
        'Retry-After': retryAfter.toString(),
      },
    }
  );
}

/** Route-specific buckets remain in force for beta testers; only the default tier is shared. */
const TIERS_FOR_EVERYONE = new Set<RateLimitTier>([
  'strict', 'standard', 'photo-search', 'photo-resolve', 'tiktok-page', 'share-link',
]);

export function getRouteTier(pathname: string, userId?: string): RateLimitTier {
  const routeTier = Object.entries(ROUTE_TIERS).find(([route]) => pathname.startsWith(route))?.[1];

  if (routeTier && TIERS_FOR_EVERYONE.has(routeTier)) {
    return routeTier;
  }

  if (userId && isBetaTester(userId)) {
    return 'relaxed';
  }

  return routeTier ?? 'relaxed';
}

export function addRateLimitHeaders(
  response: NextResponse,
  result: RateLimitResult
): NextResponse {
  if (result.limit > 0) {
    response.headers.set('X-RateLimit-Limit', result.limit.toString());
    response.headers.set('X-RateLimit-Remaining', result.remaining.toString());
    response.headers.set('X-RateLimit-Reset', result.reset.toString());
  }
  return response;
}
