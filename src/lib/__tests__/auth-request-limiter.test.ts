/** @jest-environment node */
jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: jest.fn(),
  getClientIdentifier: jest.fn((request: Request) => `ip:${request.headers.get('x-vercel-forwarded-for') ?? request.headers.get('x-forwarded-for') ?? 'unknown'}`),
  getEmailRateLimitIdentifier: jest.fn(async (email: string) => `email:${email.trim().toLowerCase()}`),
}));

import { checkRateLimit } from '@/lib/rate-limit';
import { checkAuthRequestLimit, getAuthAction, getSubmittedAuthEmail } from '../auth-request-limiter';

const passing = { success: true, limit: 20, remaining: 19, reset: Date.now() + 60_000 };
const blocked = { success: false, limit: 5, remaining: 0, reset: Date.now() + 60_000 };

// jest.setup.js replaces the global Request with a mock that cannot clone, so
// build the small surface the limiter reads: method, headers and a cloned body.
function post(_path: string, contentType: string, body: string, ip = '203.0.113.10'): Request {
  return {
    method: 'POST',
    headers: new Headers({ 'content-type': contentType, 'x-vercel-forwarded-for': ip }),
    clone: () => ({
      json: async () => JSON.parse(body) as unknown,
      text: async () => body,
    }),
  } as unknown as Request;
}

describe('auth request rate limiting', () => {
  beforeEach(() => {
    (checkRateLimit as jest.Mock).mockReset().mockResolvedValue(passing);
  });

  it('maps each auth POST to its own action and ignores everything else', () => {
    expect(getAuthAction('POST', '/api/auth/register')).toBe('register');
    expect(getAuthAction('POST', '/api/auth/resend-verification')).toBe('resend');
    expect(getAuthAction('POST', '/api/auth/verify-email')).toBe('verify');
    expect(getAuthAction('POST', '/api/auth/callback/credentials')).toBe('login');
    expect(getAuthAction('POST', '/api/auth/signin/google')).toBe('oauth');
    expect(getAuthAction('POST', '/api/auth/signin')).toBe('oauth');
    expect(getAuthAction('GET', '/api/auth/register')).toBeNull();
    expect(getAuthAction('POST', '/api/auth/callback/google')).toBeNull();
    expect(getAuthAction('POST', '/api/auth/signout')).toBeNull();
  });

  it('gives each action a separate IP bucket so one household signing up does not lock out the next', async () => {
    await checkAuthRequestLimit(post('/api/auth/register', 'application/json', '{"email":"a@example.com"}'), 'register');
    await checkAuthRequestLimit(post('/api/auth/verify-email', 'application/json', '{"email":"a@example.com"}'), 'verify');
    await checkAuthRequestLimit(post('/api/auth/callback/credentials', 'application/x-www-form-urlencoded', 'email=a%40example.com'), 'login');
    await checkAuthRequestLimit(post('/api/auth/signin/google', 'application/x-www-form-urlencoded', 'csrfToken=x'), 'oauth');

    const ipTiers = (checkRateLimit as jest.Mock).mock.calls
      .filter(([identifier]) => String(identifier).startsWith('ip:'))
      .map(([, tier]) => tier);
    expect(ipTiers).toEqual(['auth-register-ip', 'auth-verify-ip', 'auth-login-ip', 'auth-oauth-ip']);
  });

  it('limits a credentials login by platform IP and normalized email from a form body', async () => {
    const request = post('/api/auth/callback/credentials', 'application/x-www-form-urlencoded',
      'email=%20Alice%40Example.com%20&password=secret');

    expect(await checkAuthRequestLimit(request, 'login')).toBeNull();
    expect(checkRateLimit).toHaveBeenNthCalledWith(1, 'ip:203.0.113.10', 'auth-login-ip');
    expect(checkRateLimit).toHaveBeenNthCalledWith(2, 'email:alice@example.com', 'auth-login-email');
  });

  it('reads the last duplicate form email, the value @auth/core hands to authorize', async () => {
    const request = post('/api/auth/callback/credentials', 'application/x-www-form-urlencoded',
      'email=decoy%40example.com&email=target%40example.com&password=secret');

    expect(await getSubmittedAuthEmail(request, 'login')).toBe('target@example.com');
    expect(await checkAuthRequestLimit(request, 'login')).toBeNull();
    expect(checkRateLimit).toHaveBeenNthCalledWith(2, 'email:target@example.com', 'auth-login-email');
  });

  it('blocks when the email bucket is exhausted after the IP bucket passes', async () => {
    (checkRateLimit as jest.Mock).mockResolvedValueOnce(passing).mockResolvedValueOnce(blocked);
    const request = post('/api/auth/register', 'application/json', JSON.stringify({ email: 'person@example.com' }));

    expect(await checkAuthRequestLimit(request, 'register')).toBe(blocked);
  });

  it('stops at the IP bucket without reading the body', async () => {
    (checkRateLimit as jest.Mock).mockResolvedValueOnce(blocked);
    const request = post('/api/auth/register', 'application/json', JSON.stringify({ email: 'person@example.com' }));

    expect(await checkAuthRequestLimit(request, 'register')).toBe(blocked);
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
  });

  it('never applies an email bucket to Google sign-in', async () => {
    const request = post('/api/auth/signin/google', 'application/json', JSON.stringify({ email: 'x@example.com' }));

    expect(await checkAuthRequestLimit(request, 'oauth')).toBeNull();
    expect(checkRateLimit).toHaveBeenCalledTimes(1);
  });

  it('reads the email from exactly the body formats each handler accepts', async () => {
    const json = JSON.stringify({ email: 'person@example.com' });
    // App routes and NextAuth both accept a JSON content type with parameters.
    expect(await getSubmittedAuthEmail(post('/api/auth/register', 'application/json; charset=utf-8', json), 'register'))
      .toBe('person@example.com');
    // NextAuth's credentials callback also parses form bodies; the app routes do not.
    expect(await getSubmittedAuthEmail(post('/api/auth/callback/credentials', 'application/x-www-form-urlencoded', 'email=a%40b.co'), 'login'))
      .toBe('a@b.co');
    expect(await getSubmittedAuthEmail(post('/api/auth/register', 'application/x-www-form-urlencoded', 'email=a%40b.co'), 'register'))
      .toBeNull();
    // No handler acts on a JSON body labelled text/plain, so there is nothing to count.
    expect(await getSubmittedAuthEmail(post('/api/auth/register', 'text/plain', json), 'register')).toBeNull();
    expect(await getSubmittedAuthEmail(post('/api/auth/register', 'application/json', '{not json'), 'register')).toBeNull();
  });
});
