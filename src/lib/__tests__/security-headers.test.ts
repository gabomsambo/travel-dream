/**
 * @jest-environment node
 */
import { BOTID_PROXY_PREFIX } from '@/lib/middleware-paths';

// eslint-disable-next-line @typescript-eslint/no-require-imports
const { getPathMatch } = require('next/dist/shared/lib/router/utils/path-match') as {
  getPathMatch: (
    path: string,
    options: { strict: boolean; removeUnnamedParams: boolean; sensitive: boolean },
  ) => (pathname: string) => false | Record<string, string>;
};
import {
  ALL_PATHS_SOURCE,
  BOTID_EXCLUDED_SEGMENT,
  FRAMING_PATHS_SOURCE,
  REPORT_ONLY_POLICY,
  securityHeaderRules,
  type SecurityHeader,
} from '@/lib/security-headers';

function matches(source: string, pathname: string): boolean {
  const match = getPathMatch(source, { strict: true, removeUnnamedParams: true, sensitive: false });
  return Boolean(match(pathname));
}

function headersFor(pathname: string, rules: { source: string; headers: SecurityHeader[] }[]): Map<string, string[]> {
  const found = new Map<string, string[]>();
  for (const rule of rules) {
    if (!matches(rule.source, pathname)) continue;
    for (const header of rule.headers) {
      const values = found.get(header.key) ?? [];
      values.push(header.value);
      found.set(header.key, values);
    }
  }
  return found;
}

function directive(policy: string, name: string): string {
  const part = policy.split(';').map((piece) => piece.trim()).find((piece) => piece.startsWith(`${name} `) || piece === name);
  if (!part) throw new Error(`missing CSP directive ${name}`);
  return part;
}

describe('security headers', () => {
  const rules = securityHeaderRules();

  it('sends the enforcing headers on pages and API routes', () => {
    for (const pathname of ['/', '/login', '/inbox', '/api/places', '/share-target']) {
      const headers = headersFor(pathname, rules);
      expect(headers.get('Strict-Transport-Security')).toEqual(['max-age=63072000; includeSubDomains']);
      expect(headers.get('X-Content-Type-Options')).toEqual(['nosniff']);
      expect(headers.get('Referrer-Policy')).toEqual(['strict-origin-when-cross-origin']);
      expect(headers.get('Permissions-Policy')).toEqual(['camera=(), microphone=(), geolocation=(self)']);
      expect(headers.get('X-Frame-Options')).toEqual(['DENY']);
      expect(headers.get('Content-Security-Policy')).toEqual(["frame-ancestors 'none'"]);
    }
  });

  it('ships the full policy as report-only, with Mapbox, Blob, and BotID hosts', () => {
    const headers = headersFor('/login', rules);
    const reportOnly = headers.get('Content-Security-Policy-Report-Only');
    expect(reportOnly).toEqual([REPORT_ONLY_POLICY]);
    const policy = reportOnly?.[0] ?? '';

    expect(policy).not.toMatch(/report-uri|report-to/i);
    expect(directive(policy, 'worker-src')).toContain('blob:');
    expect(directive(policy, 'child-src')).toContain('blob:');
    expect(directive(policy, 'connect-src')).toContain('https://api.mapbox.com');
    expect(directive(policy, 'connect-src')).toContain('https://events.mapbox.com');
    expect(directive(policy, 'connect-src')).toContain('https://*.tiles.mapbox.com');
    expect(directive(policy, 'img-src')).toContain('blob:');
    expect(directive(policy, 'img-src')).toContain('https://*.public.blob.vercel-storage.com');
    expect(directive(policy, 'img-src')).toContain('https://*.private.blob.vercel-storage.com');
    expect(directive(policy, 'img-src')).toContain('https://images.pexels.com');
    expect(directive(policy, 'img-src')).toContain('https://upload.wikimedia.org');
    expect(directive(policy, 'img-src')).toContain('https://thumb.wikimedia.org');
    expect(directive(policy, 'img-src')).toContain('https://*.googleusercontent.com');
    expect(directive(policy, 'connect-src')).toContain('https://*.public.blob.vercel-storage.com');
    expect(directive(policy, 'connect-src')).toContain('https://vercel.com');
    expect(directive(policy, 'script-src')).toContain('https://api.vercel.com');
    expect(directive(policy, 'connect-src')).toContain('https://api.vercel.com');
    expect(directive(policy, 'frame-ancestors')).toBe("frame-ancestors 'none'");

    const enforcing = headers.get('Content-Security-Policy')?.[0] ?? '';
    expect(enforcing).toBe("frame-ancestors 'none'");
    expect(enforcing).not.toContain('script-src');
  });

  it('does not apply DENY framing to the BotID challenge path', () => {
    expect(BOTID_PROXY_PREFIX.startsWith(`/${BOTID_EXCLUDED_SEGMENT}/`)).toBe(true);
    const challenge = `${BOTID_PROXY_PREFIX}a-4-a/c.js`;
    expect(matches(ALL_PATHS_SOURCE, '/')).toBe(true);
    expect(matches(ALL_PATHS_SOURCE, challenge)).toBe(true);
    expect(matches(FRAMING_PATHS_SOURCE, '/')).toBe(true);
    expect(matches(FRAMING_PATHS_SOURCE, '/login')).toBe(true);
    expect(matches(FRAMING_PATHS_SOURCE, challenge)).toBe(false);

    const headers = headersFor(challenge, rules);
    expect(headers.get('X-Frame-Options')).toBeUndefined();
    expect(headers.get('Content-Security-Policy')).toBeUndefined();
    expect(headers.get('Content-Security-Policy-Report-Only')?.[0]).toContain("worker-src 'self' blob:");
    expect(headers.get('Strict-Transport-Security')?.[0]).toContain('includeSubDomains');
  });
});

describe('next.config.js header wiring', () => {
  it('keeps DENY off the BotID path and lets withBotId frame that path from this origin', async () => {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const nextConfig = require('../../../next.config.js') as {
      headers?: () => Promise<{ source: string; headers: SecurityHeader[] }[]>;
    };
    const rules = await nextConfig.headers?.();
    expect(rules?.length).toBeGreaterThanOrEqual(3);

    const login = headersFor('/login', rules ?? []);
    expect(login.get('X-Frame-Options')).toEqual(['DENY']);
    expect(login.get('Content-Security-Policy')).toEqual(["frame-ancestors 'none'"]);
    expect(login.get('Content-Security-Policy-Report-Only')?.[0]).toContain('blob:');

    const challenge = headersFor(`${BOTID_PROXY_PREFIX}a-4-a/c.js`, rules ?? []);
    expect(challenge.get('X-Frame-Options')).toEqual(['SAMEORIGIN']);
    expect(challenge.get('Content-Security-Policy')).toEqual(["frame-ancestors 'self'"]);
    expect(challenge.get('X-Frame-Options')).not.toContain('DENY');
  });
});
