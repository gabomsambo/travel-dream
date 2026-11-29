import { NextRequest } from 'next/server';
import { Ratelimit } from '@upstash/ratelimit';

jest.mock('@upstash/ratelimit', () => ({
  Ratelimit: Object.assign(
    jest.fn().mockImplementation(() => ({
      limit: jest.fn().mockResolvedValue({
        success: true,
        limit: 100,
        remaining: 99,
        reset: Date.now() + 60000,
      }),
      getRemaining: jest.fn().mockResolvedValue({ remaining: 7, reset: Date.now() + 60000 }),
    })),
    { slidingWindow: jest.fn(() => jest.fn()) },
  ),
}));

jest.mock('@upstash/redis', () => ({
  Redis: jest.fn().mockImplementation(() => ({})),
}));

import {
  getClientIdentifier,
  isBetaTester,
  checkRateLimit,
  getRateLimitRemaining,
  getRouteTier,
  rateLimitResponse,
} from '../rate-limit';

function createMockRequest(options: {
  headers?: Record<string, string>;
  userId?: string;
}): NextRequest {
  const headers = new Headers();
  if (options.headers) {
    Object.entries(options.headers).forEach(([key, value]) => {
      headers.set(key, value);
    });
  }

  return {
    headers,
    nextUrl: { pathname: '/api/test' },
  } as unknown as NextRequest;
}

describe('rate-limit', () => {
  const originalEnv = process.env;

  beforeEach(() => {
    jest.resetModules();
    process.env = { ...originalEnv };
  });

  afterAll(() => {
    process.env = originalEnv;
  });

  describe('getClientIdentifier', () => {
    test('returns user ID when provided', () => {
      const req = createMockRequest({ headers: {} });
      expect(getClientIdentifier(req, 'usr_123')).toBe('user:usr_123');
    });

    test('ignores cf-connecting-ip (spoofable — this app is not behind Cloudflare)', () => {
      const req = createMockRequest({
        headers: { 'cf-connecting-ip': '1.2.3.4' },
      });
      expect(getClientIdentifier(req)).toBe('ip:unknown');
    });

    test('ignores x-real-ip (spoofable — not set by the platform)', () => {
      const req = createMockRequest({
        headers: { 'x-real-ip': '5.6.7.8' },
      });
      expect(getClientIdentifier(req)).toBe('ip:unknown');
    });

    test('returns IP from x-forwarded-for header (first IP)', () => {
      const req = createMockRequest({
        headers: { 'x-forwarded-for': '1.2.3.4, 5.6.7.8, 9.10.11.12' },
      });
      expect(getClientIdentifier(req)).toBe('ip:1.2.3.4');
    });

    test('prefers platform x-vercel-forwarded-for over x-forwarded-for', () => {
      const req = createMockRequest({
        headers: {
          'x-vercel-forwarded-for': '9.9.9.9',
          'x-forwarded-for': '1.2.3.4',
        },
      });
      expect(getClientIdentifier(req)).toBe('ip:9.9.9.9');
    });

    test('spoofable headers cannot displace the platform-set client IP', () => {
      const req = createMockRequest({
        headers: {
          'cf-connecting-ip': '1.1.1.1',
          'x-real-ip': '2.2.2.2',
          'x-forwarded-for': '3.3.3.3',
        },
      });
      expect(getClientIdentifier(req)).toBe('ip:3.3.3.3');
    });

    test('returns "ip:unknown" when no headers available', () => {
      const req = createMockRequest({ headers: {} });
      expect(getClientIdentifier(req)).toBe('ip:unknown');
    });

    test('prioritizes user ID over IP headers', () => {
      const req = createMockRequest({
        headers: { 'cf-connecting-ip': '1.2.3.4' },
      });
      expect(getClientIdentifier(req, 'usr_456')).toBe('user:usr_456');
    });
  });

  describe('isBetaTester', () => {
    test('returns true for listed users', () => {
      process.env.BETA_TESTER_IDS = 'usr_123,usr_456';
      expect(isBetaTester('usr_123')).toBe(true);
      expect(isBetaTester('usr_456')).toBe(true);
    });

    test('returns false for unlisted users', () => {
      process.env.BETA_TESTER_IDS = 'usr_123,usr_456';
      expect(isBetaTester('usr_789')).toBe(false);
    });

    test('returns false when BETA_TESTER_IDS is not set', () => {
      delete process.env.BETA_TESTER_IDS;
      expect(isBetaTester('usr_123')).toBe(false);
    });

    test('handles whitespace in BETA_TESTER_IDS', () => {
      process.env.BETA_TESTER_IDS = 'usr_123 , usr_456 , usr_789';
      expect(isBetaTester('usr_456')).toBe(true);
    });
  });

  describe('getRouteTier', () => {
    test('returns auth tier for registration route', () => {
      expect(getRouteTier('/api/auth/register')).toBe('auth');
    });

    test('returns strict tier for llm-process route', () => {
      expect(getRouteTier('/api/llm-process')).toBe('strict');
      expect(getRouteTier('/api/llm-process/batch')).toBe('strict');
    });

    test('returns strict tier for upload/process route', () => {
      expect(getRouteTier('/api/upload/process')).toBe('strict');
    });

    test('keeps standard tier for the live upload sub-routes', () => {
      // The bare /api/upload route is gone; its siblings must not fall through
      // to the default 'relaxed' tier.
      expect(getRouteTier('/api/upload/sessions')).toBe('standard');
      expect(getRouteTier('/api/upload/blob-complete')).toBe('standard');
    });

    test('returns standard tier for google-places routes', () => {
      expect(getRouteTier('/api/google-places/autocomplete')).toBe('standard');
      expect(getRouteTier('/api/google-places/details')).toBe('standard');
    });

    test('returns standard tier for review place lookups', () => {
      expect(getRouteTier('/api/review/places/plc/pin')).toBe('standard');
      expect(getRouteTier('/api/review/places/plc/branches')).toBe('standard');
      expect(getRouteTier('/api/review/places/plc/city-suggestion')).toBe('standard');
      expect(getRouteTier('/api/review/postcard/plc')).toBe('relaxed');
    });

    test('returns relaxed tier for unknown routes', () => {
      expect(getRouteTier('/api/some-other-route')).toBe('relaxed');
    });

    test('keeps route-specific tiers for beta testers', () => {
      process.env.BETA_TESTER_IDS = 'usr_beta';
      expect(getRouteTier('/api/llm-process', 'usr_beta')).toBe('strict');
      expect(getRouteTier('/api/auth/register', 'usr_beta')).toBe('auth');
      expect(getRouteTier('/api/google-places/details', 'usr_beta')).toBe('standard');
      expect(getRouteTier('/api/photos/search', 'usr_beta')).toBe('photo-search');
      expect(getRouteTier('/api/share/links', 'usr_beta')).toBe('share-link');
      expect(getRouteTier('/api/places', 'usr_beta')).toBe('relaxed');
    });
  });

  describe('checkRateLimit', () => {
    test('fails closed when Redis is unavailable for paid tiers', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      const result = await checkRateLimit('test', 'strict');
      expect(result.success).toBe(false);
      expect(result.limit).toBeGreaterThan(0);
    });

    test('leaves the relaxed tier available when Redis is unavailable', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      await expect(checkRateLimit('test', 'relaxed')).resolves.toMatchObject({ success: true, limit: 0 });
    });

    test('fails closed for authentication buckets when Redis is unavailable', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      await expect(checkRateLimit('test', 'auth')).resolves.toMatchObject({ success: false });
      await expect(checkRateLimit('test', 'auth-email')).resolves.toMatchObject({ success: false });
    });

    test('fails closed for the paid phone-share extraction bucket when Redis is unavailable', async () => {
      delete process.env.UPSTASH_REDIS_REST_URL;
      delete process.env.UPSTASH_REDIS_REST_TOKEN;

      await expect(checkRateLimit('test', 'share-link')).resolves.toMatchObject({ success: false });
    });

    test('fails closed when the Redis limiter throws for a paid tier', async () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';
      const result = await checkRateLimit('test', 'standard');
      expect(result.success).toBe(true);
      const limiter = (Ratelimit as unknown as jest.Mock).mock.results.at(-1)?.value as { limit: jest.Mock };
      limiter.limit.mockRejectedValueOnce(new Error('redis unavailable'));

      await expect(checkRateLimit('test', 'standard')).resolves.toMatchObject({ success: false });
    });

    test('hashes normalized email into an opaque rate-limit identifier', async () => {
      Object.defineProperty(globalThis, 'crypto', {
        configurable: true,
        value: require('node:crypto').webcrypto,
      });
      const { getEmailRateLimitIdentifier } = await import('../rate-limit');
      const first = await getEmailRateLimitIdentifier(' Alice@Example.com ');
      const second = await getEmailRateLimitIdentifier('alice@example.com');
      expect(first).toBe(second);
      expect(first).not.toContain('alice@example.com');
    });
  });

  describe('getRateLimitRemaining', () => {
    test('reads current allowance without consuming a request', async () => {
      process.env.UPSTASH_REDIS_REST_URL = 'https://redis.example.test';
      process.env.UPSTASH_REDIS_REST_TOKEN = 'test-token';

      await expect(getRateLimitRemaining('user:alice', 'tiktok-page')).resolves.toBe(7);
      const ratelimitMock = Ratelimit as unknown as jest.Mock;
      const limiter = ratelimitMock.mock.results.at(-1)?.value as {
        limit: jest.Mock;
        getRemaining: jest.Mock;
      };
      expect(limiter.getRemaining).toHaveBeenCalledWith('user:alice');
      expect(limiter.limit).not.toHaveBeenCalled();
    });
  });

  describe('rateLimitResponse', () => {
    test('returns 429 status with proper headers', () => {
      const result = {
        success: false,
        limit: 5,
        remaining: 0,
        reset: Date.now() + 60000,
      };

      const response = rateLimitResponse(result);
      expect(response.status).toBe(429);
      expect(response.headers.get('X-RateLimit-Limit')).toBe('5');
      expect(response.headers.get('X-RateLimit-Remaining')).toBe('0');
      expect(response.headers.get('Retry-After')).toBeDefined();
    });

    test('includes error message in response body', async () => {
      const result = {
        success: false,
        limit: 5,
        remaining: 0,
        reset: Date.now() + 60000,
      };

      const response = rateLimitResponse(result);
      const body = await response.json();
      expect(body.error).toBe('Too many requests');
      expect(body.message).toContain('Rate limit exceeded');
    });
  });
});
