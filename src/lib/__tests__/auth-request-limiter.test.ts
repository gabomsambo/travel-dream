/** @jest-environment node */
jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: jest.fn(),
  getClientIdentifier: jest.fn((request: Request) => `ip:${request.headers.get('x-vercel-forwarded-for') ?? request.headers.get('x-forwarded-for') ?? 'unknown'}`),
  getEmailRateLimitIdentifier: jest.fn(async (email: string) => `email:${email.trim().toLowerCase()}`),
}));

import { checkRateLimit, getEmailRateLimitIdentifier } from '@/lib/rate-limit';
import { checkAuthRequestLimit, getSubmittedAuthEmail } from '../auth-request-limiter';

const passing = { success: true, limit: 5, remaining: 4, reset: Date.now() + 60_000 };
const blocked = { success: false, limit: 5, remaining: 0, reset: Date.now() + 60_000 };

function mockRequest(method: string, headers: Record<string, string>, body = ''): Request {
  const requestHeaders = new Headers(headers);
  return {
    method,
    headers: requestHeaders,
    clone: () => ({
      formData: async () => new URLSearchParams(body),
      json: async () => JSON.parse(body) as unknown,
    }),
  } as unknown as Request;
}

describe('auth request rate limiting', () => {
  beforeEach(() => {
    (checkRateLimit as jest.Mock).mockReset().mockResolvedValue(passing);
    Object.defineProperty(globalThis, 'crypto', {
      configurable: true,
      value: require('node:crypto').webcrypto,
    });
  });

  it('limits a credentials callback by platform IP and normalized email', async () => {
    const request = mockRequest('POST', {
        'content-type': 'application/x-www-form-urlencoded',
        'x-vercel-forwarded-for': '203.0.113.10',
      }, 'email=%20Alice%40Example.com%20&password=secret');
    expect(await getSubmittedAuthEmail(request)).toBe(' Alice@Example.com ');

    expect(await checkAuthRequestLimit(request)).toBeNull();
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, 'ip:203.0.113.10', 'auth');
    expect(checkRateLimit).toHaveBeenNthCalledWith(
      2,
      await getEmailRateLimitIdentifier('Alice@Example.com'),
      'auth-email',
    );
  });

  it('blocks when the email bucket is exhausted after the IP bucket passes', async () => {
    (checkRateLimit as jest.Mock)
      .mockResolvedValueOnce(passing)
      .mockResolvedValueOnce(blocked);
    const request = mockRequest('POST', {
      'content-type': 'application/json', 'x-forwarded-for': '203.0.113.11',
    }, JSON.stringify({ email: 'person@example.com' }));

    expect(await checkAuthRequestLimit(request)).toBe(blocked);
  });

  it('limits GET verification attempts by IP without requiring an email body', async () => {
    const request = mockRequest('GET', { 'x-forwarded-for': '203.0.113.12' });

    expect(await checkAuthRequestLimit(request)).toBeNull();
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
    expect(checkRateLimit).toHaveBeenCalledWith('ip:203.0.113.12', 'auth');
  });
});
