/**
 * @jest-environment node
 *
 * The Origin check has to run inside middleware, ahead of the login redirect
 * and the CRON_SECRET bypass. These calls go through that wrapper.
 */
jest.mock('next-auth', () => ({
  __esModule: true,
  default: () => ({
    auth: (handler: (req: unknown) => Promise<Response>) => handler,
  }),
}));

jest.mock('@/lib/auth.config', () => ({ authConfig: {} }));

jest.mock('@/lib/rate-limit', () => ({
  checkRateLimit: jest.fn(async () => ({ success: true, limit: 10, remaining: 9, reset: Date.now() + 1000 })),
  getClientIdentifier: jest.fn(() => 'ip:test'),
  getRouteTier: jest.fn(() => 'standard'),
  rateLimitResponse: jest.fn(),
}));

jest.mock('@/lib/auth-request-limiter', () => ({
  checkAuthRequestLimit: jest.fn(async () => null),
  getAuthAction: jest.fn(() => null),
}));

// jest.setup.js replaces next/server with a shim that has no next() or redirect().
jest.mock('next/server', () => {
  class HeaderMap {
    private readonly values = new Map<string, string>();

    constructor(init?: HeadersInit) {
      const entries: [string, string][] = [];
      if (init instanceof Headers) {
        init.forEach((value, key) => entries.push([key.toLowerCase(), value]));
      } else if (Array.isArray(init)) {
        for (const [key, value] of init) entries.push([key.toLowerCase(), value]);
      } else if (init) {
        for (const [key, value] of Object.entries(init)) entries.push([key.toLowerCase(), String(value)]);
      }
      for (const [key, value] of entries) this.values.set(key, value);
    }

    get(name: string): string | null {
      return this.values.get(name.toLowerCase()) ?? null;
    }
  }

  class MockRequest {
    url: string;
    method: string;
    headers: HeaderMap;
    nextUrl: URL;

    constructor(url: string, options: { method?: string; headers?: HeadersInit } = {}) {
      this.url = url;
      this.method = options.method || 'GET';
      this.headers = new HeaderMap(options.headers);
      this.nextUrl = new URL(url);
    }
  }

  class MockResponse {
    body: unknown;
    status: number;
    headers: HeaderMap;

    constructor(body: unknown, options: { status?: number; headers?: HeadersInit } = {}) {
      this.body = body;
      this.status = options.status || 200;
      this.headers = new HeaderMap(options.headers);
    }

    async json(): Promise<unknown> {
      return typeof this.body === 'string' ? JSON.parse(this.body) : this.body;
    }

    static json(data: unknown, options: { status?: number; headers?: HeadersInit } = {}) {
      return new MockResponse(JSON.stringify(data), {
        status: options.status || 200,
        headers: { 'content-type': 'application/json', ...options.headers },
      });
    }

    static next() {
      return new MockResponse(null, { status: 200 });
    }

    static redirect(url: URL | string, status = 307) {
      return new MockResponse(null, { status, headers: { location: String(url) } });
    }
  }

  return { NextRequest: MockRequest, NextResponse: MockResponse };
});

import { NextRequest } from 'next/server';
import middleware from '@/middleware';

// NODE_ENV is typed read-only by @types/node; the tests still need to drive it.
const mutableEnv = process.env as Record<string, string | undefined>;

const ORIGINAL_VERCEL_ENV = process.env.VERCEL_ENV;
const ORIGINAL_NODE_ENV = process.env.NODE_ENV;

afterEach(() => {
  if (ORIGINAL_VERCEL_ENV === undefined) delete mutableEnv.VERCEL_ENV;
  else mutableEnv.VERCEL_ENV = ORIGINAL_VERCEL_ENV;
  if (ORIGINAL_NODE_ENV === undefined) delete mutableEnv.NODE_ENV;
  else mutableEnv.NODE_ENV = ORIGINAL_NODE_ENV;
});

const run = middleware as (req: NextRequest) => Promise<Response>;

function call(method: string, pathname: string, origin?: string): Promise<Response> {
  const headers = new Headers();
  if (origin !== undefined) headers.set('origin', origin);
  return run(new NextRequest(`https://tabidreams.com${pathname}`, { method, headers }));
}

describe('middleware Origin check', () => {
  it('rejects a cross-site write and lets the public origin through to the login redirect', async () => {
    const rejected = await call('POST', '/api/places', 'https://evil.example');
    expect(rejected.status).toBe(403);
    expect(await rejected.json()).toEqual({ error: 'cross-origin' });

    const allowed = await call('POST', '/api/places', 'https://tabidreams.com');
    expect(allowed.status).not.toBe(403);
    expect(allowed.headers.get('location')).toContain('/login');

    const noOrigin = await call('POST', '/api/inbox/links');
    expect(noOrigin.status).not.toBe(403);
  });

  it('does not reject the Shortcut, the share target, or CRON_SECRET routes', async () => {
    const shortcut = await call('POST', '/api/share/links', 'https://shortcuts.example');
    expect(shortcut.status).not.toBe(403);

    const subpath = await call('POST', '/api/share/links/extra', 'https://shortcuts.example');
    expect(subpath.status).toBe(403);

    const shareTarget = await call('POST', '/share-target', 'https://android.example');
    expect(shareTarget.status).not.toBe(403);

    for (const pathname of [
      '/api/mass-upload/cron',
      '/api/mass-upload/process',
      '/api/tiktok/diagnostic',
      '/api/instagram/diagnostic',
    ]) {
      const response = await call('POST', pathname, 'https://vercel.example');
      expect(response.status).not.toBe(403);
      expect(response.headers.get('location')).toBeNull();
    }
  });

  it('rejects a loopback Origin unless NODE_ENV is development', async () => {
    mutableEnv.NODE_ENV = 'production';
    expect((await call('POST', '/api/places', 'http://localhost:3000')).status).toBe(403);

    mutableEnv.VERCEL_ENV = 'preview';
    expect((await call('POST', '/api/places', 'http://localhost:3000')).status).toBe(403);

    delete mutableEnv.VERCEL_ENV;
    mutableEnv.NODE_ENV = 'development';
    expect((await call('POST', '/api/places', 'http://localhost:3000')).status).not.toBe(403);
  });
});
