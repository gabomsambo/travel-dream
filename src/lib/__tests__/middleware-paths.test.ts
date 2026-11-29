import { isBotIdProxyPath, isPublicPath, isStaticAssetPath } from '../middleware-paths';

describe('middleware path classification', () => {
  it('skips known static paths but never treats API paths as static', () => {
    expect(isStaticAssetPath('/_next/static/chunks/app.js')).toBe(true);
    expect(isStaticAssetPath('/favicon.ico')).toBe(true);
    expect(isStaticAssetPath('/photo.webp')).toBe(true);
    expect(isStaticAssetPath('/api/places/abc.def')).toBe(false);
    expect(isStaticAssetPath('/api/export/file.csv')).toBe(false);
    expect(isStaticAssetPath('/api/photos/x.png')).toBe(false);
    // A dot alone no longer exempts a path from auth and rate limiting.
    expect(isStaticAssetPath('/library/some.place')).toBe(false);
  });

  it('lets signed-out metadata files through without exempting API paths', () => {
    expect(isStaticAssetPath('/manifest.webmanifest')).toBe(true);
    expect(isStaticAssetPath('/robots.txt')).toBe(true);
    expect(isStaticAssetPath('/sitemap.xml')).toBe(true);
    expect(isStaticAssetPath('/api/manifest.webmanifest')).toBe(false);
    expect(isStaticAssetPath('/api/robots.txt')).toBe(false);
    expect(isStaticAssetPath('/api/sitemap.xml')).toBe(false);
    expect(isStaticAssetPath('/manifest.webmanifestx')).toBe(false);
  });

  it('lets the BotID challenge proxy through for signed-out visitors', () => {
    expect(isBotIdProxyPath('/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/a-4-a/c.js')).toBe(true);
    expect(isBotIdProxyPath('/149e9513-01fa-4fb0-aad4-566afd725d1b/2d206a39-8ed7-437e-a3be-862e0f06eea3/verify')).toBe(true);
    expect(isBotIdProxyPath('/library')).toBe(false);
  });

  it('matches the proxy prefix withBotId configures', async () => {
    const { withBotId } = await import('botid/next/config');
    const rewrites = await withBotId({}).rewrites?.();
    expect(Array.isArray(rewrites) && rewrites.length).toBeTruthy();
    if (!Array.isArray(rewrites)) return;
    for (const { source } of rewrites) {
      expect(isBotIdProxyPath(source)).toBe(true);
    }
  });

  it('keeps the email confirmation page public', () => {
    expect(isPublicPath('/verify-email')).toBe(true);
    expect(isPublicPath('/verify-email/nested')).toBe(true);
    expect(isPublicPath('/library')).toBe(false);
  });
});
