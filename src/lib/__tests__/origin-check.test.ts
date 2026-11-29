/**
 * @jest-environment node
 */
import { NextRequest } from 'next/server';
import {
  PRODUCTION_ORIGIN,
  crossOriginApiRejection,
  isAllowedApiOrigin,
  isOriginCheckExempt,
} from '@/lib/origin-check';

const ORIGINAL_VERCEL_ENV = process.env.VERCEL_ENV;

afterEach(() => {
  if (ORIGINAL_VERCEL_ENV === undefined) delete process.env.VERCEL_ENV;
  else process.env.VERCEL_ENV = ORIGINAL_VERCEL_ENV;
});

function request(method: string, pathname: string, origin?: string): NextRequest {
  // jest.setup.js's NextRequest only copies plain header objects.
  const headers: Record<string, string> = {};
  if (origin !== undefined) headers.origin = origin;
  return new NextRequest(`https://tabidreams.com${pathname}`, { method, headers });
}

async function verdict(method: string, pathname: string, origin?: string): Promise<number | null> {
  const response = crossOriginApiRejection(request(method, pathname, origin));
  if (!response) return null;
  expect(response.headers.get('Cache-Control')).toBe('no-store');
  expect(await response.json()).toEqual({ error: 'cross-origin' });
  return response.status;
}

describe('API Origin check', () => {
  it('rejects a state-changing API call whose Origin is some other site', async () => {
    expect(await verdict('POST', '/api/places', 'https://evil.example')).toBe(403);
    expect(await verdict('PUT', '/api/places/plc_1', 'https://evil.example')).toBe(403);
    expect(await verdict('PATCH', '/api/places/plc_1', 'https://evil.example')).toBe(403);
    expect(await verdict('DELETE', '/api/places/plc_1', 'https://evil.example')).toBe(403);
    expect(await verdict('POST', '/api/places', 'https://tabidreams.com.evil.example')).toBe(403);
    expect(await verdict('POST', '/api/places', 'https://www.tabidreams.com')).toBe(403);
    expect(await verdict('POST', '/api/places', 'null')).toBe(403);
    expect(await verdict('POST', '/api/places', 'https://tabidreams.com/inbox')).toBe(403);
  });

  it('allows the public site, a missing Origin, and safe reads', async () => {
    expect(await verdict('POST', '/api/places', PRODUCTION_ORIGIN)).toBeNull();
    expect(await verdict('POST', '/api/places', 'https://TabiDreams.com')).toBeNull();
    expect(await verdict('POST', '/api/places')).toBeNull();
    expect(await verdict('GET', '/api/places', 'https://evil.example')).toBeNull();
    expect(await verdict('POST', '/share-from-phone', 'https://evil.example')).toBeNull();
  });

  it('allows localhost only outside Vercel production', async () => {
    delete process.env.VERCEL_ENV;
    expect(isAllowedApiOrigin('http://localhost:3000')).toBe(true);
    expect(isAllowedApiOrigin('http://127.0.0.1:3000')).toBe(true);
    expect(isAllowedApiOrigin('http://[::1]:3000')).toBe(true);
    expect(await verdict('POST', '/api/blob/upload', 'http://localhost:3000')).toBeNull();

    process.env.VERCEL_ENV = 'preview';
    expect(await verdict('POST', '/api/places', 'http://localhost:3000')).toBeNull();

    process.env.VERCEL_ENV = 'production';
    expect(isAllowedApiOrigin('http://localhost:3000')).toBe(false);
    expect(isAllowedApiOrigin('http://127.0.0.1:3000')).toBe(false);
    expect(await verdict('POST', '/api/places', 'http://localhost:3000')).toBe(403);
    expect(await verdict('POST', '/api/places', PRODUCTION_ORIGIN)).toBeNull();
    expect(isAllowedApiOrigin('http://localhost.evil.example')).toBe(false);
    expect(isAllowedApiOrigin('http://evil.example')).toBe(false);
  });

  it('exempts the Shortcut, the PWA share target, and each CRON_SECRET route', async () => {
    const exempt = [
      '/api/share/links',
      '/api/share/links/extra',
      '/share-target',
      '/share-target/confirm',
      '/api/mass-upload/cron',
      '/api/mass-upload/process',
      '/api/tiktok/diagnostic',
      '/api/instagram/diagnostic',
    ];
    for (const pathname of exempt) {
      expect(isOriginCheckExempt(pathname)).toBe(true);
      expect(await verdict('POST', pathname, 'https://evil.example')).toBeNull();
    }

    expect(isOriginCheckExempt('/api/share/links-not')).toBe(false);
    expect(isOriginCheckExempt('/api/share/tokens')).toBe(false);
    expect(isOriginCheckExempt('/api/mass-upload/start')).toBe(false);
    expect(isOriginCheckExempt('/api/mass-upload/dev-trigger')).toBe(false);
    expect(await verdict('POST', '/api/share/tokens', 'https://evil.example')).toBe(403);
    expect(await verdict('POST', '/api/mass-upload/start', 'https://evil.example')).toBe(403);
  });
});
