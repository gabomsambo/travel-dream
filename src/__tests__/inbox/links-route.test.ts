/** @jest-environment node */
import {
  ALICE,
  BOB,
  assertLocalDatabase,
  apiRequest,
  readCell,
  resetTenantFixture,
  useUniqueUuids,
} from '../helpers/tenant-fixture';

jest.mock('@/lib/auth-helpers', () => ({
  requireAuthForApi: jest.fn(),
  isAuthError: jest.fn((error: unknown) => error instanceof Error && error.message === 'Unauthorized'),
}));
jest.mock('next/server', () => {
  const actual = jest.requireActual('next/server');
  return {
    ...actual,
    after: jest.fn((callback: () => Promise<void>) => { void callback(); }),
  };
});
jest.mock('@/lib/mass-upload/dispatch', () => ({
  dispatchProcessors: jest.fn().mockResolvedValue({ spawned: 0 }),
}));
jest.mock('@/lib/link-import/resolve-short-link', () => ({
  resolveSocialShortLink: jest.fn(),
}));
jest.mock('@/lib/link-import/details', () => ({
  enrichLinkDetails: jest.fn(),
}));

import { requireAuthForApi } from '@/lib/auth-helpers';
import { enrichLinkDetails } from '@/lib/link-import/details';
import { resolveSocialShortLink } from '@/lib/link-import/resolve-short-link';
import { dispatchProcessors } from '@/lib/mass-upload/dispatch';
import { getInboxLinkItems } from '@/lib/inbox-link-items';
import { parseSocialLink } from '@/lib/link-import/url';

const CANONICAL_VIDEO = 'https://www.tiktok.com/@creator/video/7694185850497666335';
const SHORT_URL = 'https://www.tiktok.com/t/ZPLaXhYUP/';
const OTHER_SHORT_URL = 'https://www.tiktok.com/t/ZPotherShare/';

function route() {
  return require('@/app/api/inbox/links/route') as {
    POST: (request: Request) => Promise<Response>;
  };
}

async function save(url: string, caption?: string) {
  const body = caption === undefined ? { url } : { url, caption };
  return route().POST(apiRequest('http://travel.test/api/inbox/links', 'POST', body));
}

const databaseExec = (sql: string, args: unknown[] = []) => {
  const { client } = require('@/db') as {
    client: { execute: (query: { sql: string; args: unknown[] }) => Promise<unknown> };
  };
  return client.execute({ sql, args });
};

async function jsonMeta(sourceId: string) {
  return JSON.parse(String(await readCell('SELECT meta FROM sources WHERE id = ?', [sourceId]))) as {
    link: {
      postId?: string;
      canonicalUrl: string;
      originalUrl?: string;
      aliasUrls?: string[];
      captionText?: string;
      kind: string;
      resolution: { status: string };
      details?: { caption?: string; authorHandle?: string; title?: string };
      tiktokPhotoImport?: {
        status: string;
        requestedAt?: string;
        sourceIds?: string[];
        count?: number;
      };
    };
    massUpload?: { extraction?: unknown };
  };
}

beforeAll(() => {
  assertLocalDatabase();
  useUniqueUuids();
});

beforeEach(async () => {
  await resetTenantFixture();
  (requireAuthForApi as jest.Mock).mockResolvedValue(ALICE);
  (enrichLinkDetails as jest.Mock).mockResolvedValue({
    details: { author: '@creator' },
    providers: [{ provider: 'url-derived', status: 'ok', details: { author: '@creator' }, fetchedAt: '2026-01-01T00:00:00.000Z' }],
  });
  (resolveSocialShortLink as jest.Mock).mockImplementation(async (link) => ({
    link,
    resolution: { status: 'unresolved', error: 'fetch-failed' },
  }));
  (dispatchProcessors as jest.Mock).mockClear();
});

describe('POST /api/inbox/links', () => {
  it('requires authentication', async () => {
    (requireAuthForApi as jest.Mock).mockRejectedValue(new Error('Unauthorized'));
    const response = await save(CANONICAL_VIDEO);
    expect(response.status).toBe(401);
  });

  it('validates the request and refuses unsupported hosts', async () => {
    const invalidBody = await route().POST(apiRequest('http://travel.test/api/inbox/links', 'POST', { url: '' }));
    const unsupported = await save('https://example.com/travel');
    expect(invalidBody.status).toBe(400);
    expect(unsupported.status).toBe(400);
    expect(await readCell("SELECT count(*) FROM sources WHERE type = 'url'", [])).toBe(0);
  });

  it('stores a URL source with caption context in the existing queue', async () => {
    const response = await save(`${CANONICAL_VIDEO}?_r=1&utm_source=share`, 'Try the pastel de nata at Manteigaria in Lisbon');
    const body = await response.json() as { sourceId: string; url: string; meta: { link: { captionText: string; kind: string } }; duplicate: boolean };
    expect(response.status).toBe(201);
    expect(body.url).toBe(CANONICAL_VIDEO);
    expect(body.meta.link).toMatchObject({ kind: 'tiktok-video', captionText: 'Try the pastel de nata at Manteigaria in Lisbon' });
    expect(body.duplicate).toBe(false);
    expect(await readCell('SELECT type FROM sources WHERE id = ?', [body.sourceId])).toBe('url');
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [body.sourceId])).toBe('queued');
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [body.sourceId]))).toContain('Manteigaria in Lisbon');
  });

  it('automatically reads and stores Instagram preview details for a pasted link', async () => {
    (enrichLinkDetails as jest.Mock).mockResolvedValueOnce({
      details: {
        caption: 'A pastry stop in Alfama, Lisbon',
        title: 'Lisbon food spots on Instagram',
        author: 'Lisbon Bites',
        authorHandle: 'lisbonbites',
      },
      providers: [{
        provider: 'instagram-preview',
        status: 'ok',
        details: { caption: 'A pastry stop in Alfama, Lisbon', authorHandle: 'lisbonbites' },
        fetchedAt: '2026-11-29T00:00:00.000Z',
      }],
    });

    const response = await save('https://www.instagram.com/p/C8abcDEFghi/?igsh=share-token');
    const body = await response.json() as { sourceId: string; meta: { link: { canonicalUrl: string; postId?: string; details?: { caption?: string; authorHandle?: string } } } };
    expect(response.status).toBe(201);
    expect(body.meta.link).toMatchObject({
      canonicalUrl: 'https://www.instagram.com/p/C8abcDEFghi/',
      postId: 'C8abcDEFghi',
      details: { caption: 'A pastry stop in Alfama, Lisbon', authorHandle: 'lisbonbites' },
    });
    expect(enrichLinkDetails).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'instagram', kind: 'instagram-post', postId: 'C8abcDEFghi' }),
      undefined,
      { userId: ALICE.id, waitForSlot: true },
    );
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [body.sourceId])))
      .toContain('A pastry stop in Alfama, Lisbon');
  });

  it('resolves an Instagram share link to its post shortcode and dedupes it against the same post', async () => {
    const first = await (await save('https://www.instagram.com/reel/DLHx_WNoXoY/')).json() as { sourceId: string };
    const shareUrl = 'https://www.instagram.com/share/reel/BAMyqDSZOKl/?igsh=abc123';
    const resolved = parseSocialLink('https://www.instagram.com/reel/DLHx_WNoXoY/');
    if (!resolved.supported) throw new Error('reel fixture did not parse');
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: 'https://www.instagram.com/share/reel/BAMyqDSZOKl/' },
      resolution: { status: 'resolved' },
    });

    const secondResponse = await save(shareUrl);
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(resolveSocialShortLink).toHaveBeenCalledWith(
      expect.objectContaining({ kind: 'instagram-share', needsResolution: true }),
      { userId: ALICE.id },
    );
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.postId).toBe('DLHx_WNoXoY');
    expect(meta.link.postId).not.toBe('BAMyqDSZOKl');
    expect(meta.link.aliasUrls).toEqual(expect.arrayContaining(['https://www.instagram.com/share/reel/BAMyqDSZOKl/']));
  });

  it('reads a resolved Instagram share post with its own request slot', async () => {
    const resolved = parseSocialLink('https://www.instagram.com/p/C8abcDEFghi/');
    if (!resolved.supported) throw new Error('post fixture did not parse');
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: 'https://www.instagram.com/share/p/BAMyqDSZOKl/' },
      resolution: { status: 'resolved' },
    });

    const response = await save('https://www.instagram.com/share/p/BAMyqDSZOKl/');
    expect(response.status).toBe(201);
    expect(enrichLinkDetails).toHaveBeenCalledWith(
      expect.objectContaining({ postId: 'C8abcDEFghi' }),
      undefined,
      { userId: ALICE.id, waitForSlot: true },
    );
  });

  it('does not make a TikTok save wait for the shared request slot', async () => {
    const first = await save(CANONICAL_VIDEO);
    const second = await save(CANONICAL_VIDEO);
    expect(first.status).toBe(201);
    expect(second.status).toBe(200);
    expect(enrichLinkDetails).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({ platform: 'tiktok', kind: 'tiktok-video' }),
      undefined,
      { userId: ALICE.id },
    );
    expect(enrichLinkDetails).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({ platform: 'tiktok', kind: 'tiktok-video' }),
      undefined,
      { userId: ALICE.id },
    );
  });

  it('keeps an unresolved Instagram share link without inventing a postId from its token', async () => {
    const response = await save('https://www.instagram.com/share/p/BAMyqDSZOKl/');
    const body = await response.json() as { sourceId: string };
    expect(response.status).toBe(201);
    const meta = await jsonMeta(body.sourceId);
    expect(meta.link).toMatchObject({ kind: 'instagram-share', resolution: { status: 'unresolved' } });
    expect(meta.link.postId).toBeUndefined();
  });

  it('returns the existing source for the same canonical post despite tracking params', async () => {
    const first = await (await save(`${CANONICAL_VIDEO}?_r=1`)).json() as { sourceId: string };
    const secondResponse = await save(`${CANONICAL_VIDEO}?_t=other&utm_medium=share`);
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
  });

  it('merges a new caption onto a completed duplicate in place and keeps its paid extraction cache', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, processing_attempts = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        1,
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
          },
          massUpload: { extraction: { places: [{ name: 'Manteigaria' }] }, extractedAt: '2026-01-01T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const secondResponse = await save(CANONICAL_VIDEO, 'Try Manteigaria in Lisbon');
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('completed');
    expect(await readCell('SELECT processing_attempts FROM sources WHERE id = ?', [first.sourceId])).toBe(1);
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]))).toContain('Manteigaria in Lisbon');
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.captionText).toBe('Try Manteigaria in Lisbon');
    expect(meta.massUpload?.extraction).toEqual({ places: [{ name: 'Manteigaria' }] });
    expect(dispatchProcessors).not.toHaveBeenCalled();
  });

  it('keeps a pasted caption when a re-save only reads the page caption', async () => {
    const first = await (await save(CANONICAL_VIDEO, 'Check this out')).json() as { sourceId: string };
    expect((await jsonMeta(first.sourceId)).link.captionText).toBe('Check this out');

    (enrichLinkDetails as jest.Mock).mockResolvedValueOnce({
      details: { author: '@creator', caption: 'Check out this cafe in Lisbon' },
      providers: [
        {
          provider: 'tiktok-page',
          status: 'ok',
          details: { caption: 'Check out this cafe in Lisbon' },
          fetchedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });

    const secondResponse = await save(CANONICAL_VIDEO);
    expect(secondResponse.status).toBe(200);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.captionText).toBe('Check this out');
    const ocrText = String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]));
    expect(ocrText).toContain('Check this out');
    expect(ocrText).toContain('Check out this cafe in Lisbon');
  });

  it('keeps the TikTok photo import state when the same link is saved again', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
            tiktokPhotoImport: {
              status: 'imported',
              requestedAt: '2026-01-01T00:00:00.000Z',
              sourceIds: ['src_imported_one', 'src_imported_two'],
              count: 2,
            },
          },
        }),
        first.sourceId,
      ],
    );
    for (const id of ['src_imported_one', 'src_imported_two']) {
      await databaseExec(
        `INSERT INTO sources (id,user_id,type,uri,processing_status,meta,created_at,updated_at)
         VALUES (?,?,?,?,?,?,?,?)`,
        [id, ALICE.id, 'screenshot', `https://store.private.blob.vercel-storage.com/${id}.jpg`, 'completed', '{}', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z'],
      );
    }

    const secondResponse = await save(CANONICAL_VIDEO, 'Try Manteigaria in Lisbon');
    expect(secondResponse.status).toBe(200);

    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.tiktokPhotoImport).toEqual({
      status: 'imported',
      requestedAt: '2026-01-01T00:00:00.000Z',
      sourceIds: ['src_imported_one', 'src_imported_two'],
      count: 2,
    });

    const items = await getInboxLinkItems(ALICE.id);
    expect(items.find((item) => item.id === first.sourceId)).toMatchObject({
      photoImportStatus: 'imported',
      photoImportCount: 2,
    });
  });

  it('requeues a failed duplicate on repaste even without a new caption', async () => {
    const first = await (await save(CANONICAL_VIDEO, 'old caption')).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, processing_error = ? WHERE id = ?`,
      ['failed', 'gemini boom', first.sourceId],
    );

    const secondResponse = await save(CANONICAL_VIDEO);
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    expect(await readCell('SELECT processing_error FROM sources WHERE id = ?', [first.sourceId])).toBeNull();
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]))).toContain('old caption');
  });

  it('dedupes a resolved short share against an existing canonical postId', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    const resolved = parseSocialLink(CANONICAL_VIDEO);
    expect(resolved.supported).toBe(true);
    if (!resolved.supported) return;

    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: OTHER_SHORT_URL },
      resolution: { status: 'resolved' },
    });

    const secondResponse = await save(OTHER_SHORT_URL, 'Same post via share short');
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.postId).toBe('7694185850497666335');
    expect(meta.link.captionText).toBe('Same post via share short');
    expect(meta.link.aliasUrls).toEqual(expect.arrayContaining([OTHER_SHORT_URL]));
  });

  it('dedupes an unresolved short after a canonical-first save that later saw the same short', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    const resolved = parseSocialLink(CANONICAL_VIDEO);
    expect(resolved.supported).toBe(true);
    if (!resolved.supported) return;

    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: SHORT_URL },
      resolution: { status: 'resolved' },
    });
    const secondResponse = await save(SHORT_URL);
    expect(secondResponse.status).toBe(200);
    expect((await secondResponse.json() as { sourceId: string }).sourceId).toBe(first.sourceId);
    expect((await jsonMeta(first.sourceId)).link.aliasUrls).toEqual(expect.arrayContaining([SHORT_URL]));

    const unresolvedShort = parseSocialLink(SHORT_URL);
    expect(unresolvedShort.supported).toBe(true);
    if (!unresolvedShort.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: unresolvedShort.link,
      resolution: { status: 'unresolved', error: 'fetch-failed' },
    });
    const thirdResponse = await save(SHORT_URL);
    const third = await thirdResponse.json() as { sourceId: string; duplicate: boolean };
    expect(thirdResponse.status).toBe(200);
    expect(third).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [first.sourceId])).toBe(CANONICAL_VIDEO);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link).toMatchObject({
      postId: '7694185850497666335',
      canonicalUrl: CANONICAL_VIDEO,
      kind: 'tiktok-video',
      resolution: { status: 'resolved' },
    });
    expect(meta.link.aliasUrls).toEqual(expect.arrayContaining([SHORT_URL]));
  });

  it('backfills postId and canonical URI when an unresolved short later resolves', async () => {
    const firstResponse = await save(SHORT_URL);
    const first = await firstResponse.json() as { sourceId: string; url: string };
    expect(first.url).toBe(SHORT_URL);
    expect((await jsonMeta(first.sourceId)).link.postId).toBeUndefined();

    const resolved = parseSocialLink(CANONICAL_VIDEO);
    expect(resolved.supported).toBe(true);
    if (!resolved.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: SHORT_URL },
      resolution: { status: 'resolved' },
    });

    const secondResponse = await save(SHORT_URL);
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean; url: string };
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true, url: CANONICAL_VIDEO });
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [first.sourceId])).toBe(CANONICAL_VIDEO);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link).toMatchObject({
      postId: '7694185850497666335',
      canonicalUrl: CANONICAL_VIDEO,
      kind: 'tiktok-video',
      resolution: { status: 'resolved' },
    });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
  });

  it('dedupes a later unresolved short paste against a previously resolved short via originalUrl', async () => {
    const firstResponse = await save(SHORT_URL);
    const first = await firstResponse.json() as { sourceId: string };
    expect(firstResponse.status).toBe(201);

    const resolved = parseSocialLink(CANONICAL_VIDEO);
    expect(resolved.supported).toBe(true);
    if (!resolved.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: SHORT_URL },
      resolution: { status: 'resolved' },
    });
    const backfill = await save(SHORT_URL);
    expect(backfill.status).toBe(200);
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [first.sourceId])).toBe(CANONICAL_VIDEO);

    const unresolvedShort = parseSocialLink(SHORT_URL);
    expect(unresolvedShort.supported).toBe(true);
    if (!unresolvedShort.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: unresolvedShort.link,
      resolution: { status: 'unresolved', error: 'fetch-failed' },
    });
    const thirdResponse = await save(SHORT_URL);
    const third = await thirdResponse.json() as { sourceId: string; duplicate: boolean; url: string };
    expect(thirdResponse.status).toBe(200);
    expect(third).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell("SELECT count(*) FROM sources WHERE user_id = ? AND type = 'url'", [ALICE.id])).toBe(1);
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [first.sourceId])).toBe(CANONICAL_VIDEO);
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link).toMatchObject({
      postId: '7694185850497666335',
      canonicalUrl: CANONICAL_VIDEO,
      kind: 'tiktok-video',
      resolution: { status: 'resolved' },
    });
  });

  it('keeps prior oEmbed title in ocrText when an unresolved duplicate requeues', async () => {
    (enrichLinkDetails as jest.Mock).mockResolvedValueOnce({
      details: {
        title: 'Pastel de nata walk',
        author: '@creator',
      },
      providers: [
        {
          provider: 'tiktok-oembed',
          status: 'ok',
          details: {
            title: 'Pastel de nata walk',
            author: '@creator',
          },
          fetchedAt: '2026-01-01T00:00:00.000Z',
        },
      ],
    });
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]))).toContain(
      'Post title: Pastel de nata walk',
    );

    await databaseExec(
      `UPDATE sources SET processing_status = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        JSON.stringify({
          platform: 'tiktok',
          title: 'Pastel de nata walk',
          author: '@creator',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            aliasUrls: [SHORT_URL],
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            details: {
              title: 'Pastel de nata walk',
              author: '@creator',
            },
            providers: [
              {
                provider: 'tiktok-oembed',
                status: 'ok',
                details: {
                  title: 'Pastel de nata walk',
                  author: '@creator',
                },
                fetchedAt: '2026-01-01T00:00:00.000Z',
              },
            ],
          },
          massUpload: { extraction: { places: [] }, extractedAt: '2026-01-01T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    const unresolvedShort = parseSocialLink(SHORT_URL);
    expect(unresolvedShort.supported).toBe(true);
    if (!unresolvedShort.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: unresolvedShort.link,
      resolution: { status: 'unresolved', error: 'fetch-failed' },
    });
    (enrichLinkDetails as jest.Mock).mockResolvedValueOnce({
      details: { placeName: 'Ajuda' },
      providers: [
        {
          provider: 'url-derived',
          status: 'ok',
          details: { placeName: 'Ajuda' },
          fetchedAt: '2026-01-02T00:00:00.000Z',
        },
        {
          provider: 'tiktok-oembed',
          status: 'error',
          error: 'provider-unavailable',
          fetchedAt: '2026-01-02T00:00:00.000Z',
        },
      ],
    });

    (dispatchProcessors as jest.Mock).mockClear();
    const secondResponse = await save(SHORT_URL);
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    const ocrText = String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]));
    expect(ocrText).toContain('Post title: Pastel de nata walk');
    expect(ocrText).toContain('Place mentioned in link: Ajuda');
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link).toMatchObject({
      postId: '7694185850497666335',
      canonicalUrl: CANONICAL_VIDEO,
      kind: 'tiktok-video',
      resolution: { status: 'not-needed' },
    });
    expect(meta.massUpload?.extraction).toBeUndefined();
    expect(dispatchProcessors).toHaveBeenCalled();
  });

  it('requeues a completed source with no places on bare repaste', async () => {
    const first = await (await save(CANONICAL_VIDEO, 'No place named here')).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            captionText: 'No place named here',
            providers: [],
          },
          massUpload: { extraction: { places: [] }, extractedAt: '2026-01-01T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const secondResponse = await save(CANONICAL_VIDEO, 'No place named here');
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    const meta = await jsonMeta(first.sourceId);
    expect(meta.massUpload?.extraction).toBeUndefined();
    expect(dispatchProcessors).toHaveBeenCalled();
  });

  it('requeues and clears an empty extraction when a caption changes', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, processing_attempts = ?, processing_interruptions = ?, meta = ? WHERE id = ?`,
      [
        'queued',
        1,
        2,
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
          },
          massUpload: { extraction: { places: [] }, extractedAt: '2026-01-01T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const secondResponse = await save(CANONICAL_VIDEO, 'Try Manteigaria in Lisbon');
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    expect(await readCell('SELECT processing_attempts FROM sources WHERE id = ?', [first.sourceId])).toBe(0);
    expect(await readCell('SELECT processing_interruptions FROM sources WHERE id = ?', [first.sourceId])).toBe(0);
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]))).toContain('Manteigaria in Lisbon');
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.captionText).toBe('Try Manteigaria in Lisbon');
    expect(meta.massUpload?.extraction).toBeUndefined();
    expect(dispatchProcessors).toHaveBeenCalled();
  });

  it('retries a failed Instagram read from an empty extraction when a caption is added', async () => {
    const instagramUrl = 'https://www.instagram.com/p/C8abcDEFghi/';
    const first = await (await save(instagramUrl)).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        JSON.stringify({
          platform: 'instagram',
          link: {
            originalUrl: instagramUrl,
            canonicalUrl: instagramUrl,
            platform: 'instagram',
            kind: 'instagram-post',
            postId: 'C8abcDEFghi',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [{
              provider: 'instagram-preview',
              status: 'empty',
              reason: 'format_changed',
              fetchedAt: '2026-11-29T00:00:00.000Z',
            }],
          },
          massUpload: { extraction: { places: [] }, extractedAt: '2026-11-29T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const response = await save(instagramUrl, 'Convent of Christ in Tomar');
    const body = await response.json() as { sourceId: string; duplicate: boolean };
    expect(body).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    expect((await jsonMeta(first.sourceId)).massUpload?.extraction).toBeUndefined();
    expect((await jsonMeta(first.sourceId)).link.captionText).toBe('Convent of Christ in Tomar');
    expect(dispatchProcessors).toHaveBeenCalled();
  });

  it('clears a stale cached area when a new caption retries a failed source', async () => {
    const instagramUrl = 'https://www.instagram.com/p/C8abcDEFghi/';
    const first = await (await save(instagramUrl)).json() as { sourceId: string };
    await databaseExec(
      `UPDATE sources SET processing_status = ?, meta = ? WHERE id = ?`,
      [
        'failed',
        JSON.stringify({
          platform: 'instagram',
          link: {
            originalUrl: instagramUrl,
            canonicalUrl: instagramUrl,
            platform: 'instagram',
            kind: 'instagram-post',
            postId: 'C8abcDEFghi',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
          },
          massUpload: {
            extraction: { places: [{ name: 'Alfama', kind: 'landmark', city: null, country: null, admin: null }] },
            extractedAt: '2026-11-29T00:00:00.000Z',
          },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const response = await save(instagramUrl, 'Convent of Christ in Tomar');
    const body = await response.json() as { sourceId: string; duplicate: boolean };
    expect(body).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('queued');
    expect((await jsonMeta(first.sourceId)).massUpload?.extraction).toBeUndefined();
    expect((await jsonMeta(first.sourceId)).link.captionText).toBe('Convent of Christ in Tomar');
    expect(dispatchProcessors).toHaveBeenCalled();
  });

  it('updates a caption in place on a completed source that already has places', async () => {
    const first = await (await save(CANONICAL_VIDEO)).json() as { sourceId: string };
    const now = new Date().toISOString();
    await databaseExec(
      `INSERT INTO places (id,user_id,name,kind,status,created_at,updated_at) VALUES (?,?,?,?,?,?,?)`,
      ['plc_bookmarked', ALICE.id, 'Manteigaria', 'cafe', 'library', now, now],
    );
    await databaseExec('INSERT INTO sources_to_places (source_id,place_id) VALUES (?,?)', [
      first.sourceId,
      'plc_bookmarked',
    ]);
    await databaseExec(
      `UPDATE sources SET processing_status = ?, processing_attempts = ?, meta = ? WHERE id = ?`,
      [
        'completed',
        1,
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
          },
          massUpload: { extraction: { places: [] }, extractedAt: '2026-01-01T00:00:00.000Z' },
        }),
        first.sourceId,
      ],
    );

    (dispatchProcessors as jest.Mock).mockClear();
    const secondResponse = await save(CANONICAL_VIDEO, 'Try Manteigaria in Lisbon');
    const second = await secondResponse.json() as { sourceId: string; duplicate: boolean };
    expect(secondResponse.status).toBe(200);
    expect(second).toMatchObject({ sourceId: first.sourceId, duplicate: true });
    expect(await readCell('SELECT processing_status FROM sources WHERE id = ?', [first.sourceId])).toBe('completed');
    expect(await readCell('SELECT processing_attempts FROM sources WHERE id = ?', [first.sourceId])).toBe(1);
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [first.sourceId]))).toContain('Manteigaria in Lisbon');
    const meta = await jsonMeta(first.sourceId);
    expect(meta.link.captionText).toBe('Try Manteigaria in Lisbon');
    expect(meta.massUpload?.extraction).toBeUndefined();
    expect(dispatchProcessors).not.toHaveBeenCalled();
  });

  it('keeps a short link when its resolution fails', async () => {
    const response = await save(SHORT_URL);
    const body = await response.json() as { sourceId: string; url: string; meta: { link: { resolution: { status: string }; kind: string } } };
    expect(resolveSocialShortLink).toHaveBeenCalledTimes(1);
    expect(response.status).toBe(201);
    expect(body.url).toBe(SHORT_URL);
    expect(body.meta.link).toMatchObject({ kind: 'tiktok-short', resolution: { status: 'unresolved' } });
  });

  it('does not deduplicate against another tenant source with the same URL', async () => {
    await databaseExec(
      `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      ['src_bob_link', BOB.id, 'url', CANONICAL_VIDEO, 'Bob private context', 'completed', JSON.stringify({ platform: 'tiktok' }), new Date().toISOString(), new Date().toISOString()],
    );
    const response = await save(CANONICAL_VIDEO);
    const body = await response.json() as { sourceId: string; duplicate: boolean; meta: unknown };
    expect(response.status).toBe(201);
    expect(body.sourceId).not.toBe('src_bob_link');
    expect(body.duplicate).toBe(false);
    expect(JSON.stringify(body)).not.toContain('Bob private context');
    expect(await readCell("SELECT count(*) FROM sources WHERE uri = ?", [CANONICAL_VIDEO])).toBe(2);
  });

  it('does not match another tenant by postId alone', async () => {
    await databaseExec(
      `INSERT INTO sources (id,user_id,type,uri,ocr_text,processing_status,meta,created_at,updated_at)
       VALUES (?,?,?,?,?,?,?,?,?)`,
      [
        'src_bob_post',
        BOB.id,
        'url',
        CANONICAL_VIDEO,
        'Bob private context',
        'completed',
        JSON.stringify({
          platform: 'tiktok',
          link: {
            originalUrl: CANONICAL_VIDEO,
            canonicalUrl: CANONICAL_VIDEO,
            platform: 'tiktok',
            kind: 'tiktok-video',
            postId: '7694185850497666335',
            needsResolution: false,
            resolution: { status: 'not-needed' },
            providers: [],
          },
        }),
        new Date().toISOString(),
        new Date().toISOString(),
      ],
    );

    const resolved = parseSocialLink(CANONICAL_VIDEO);
    expect(resolved.supported).toBe(true);
    if (!resolved.supported) return;
    (resolveSocialShortLink as jest.Mock).mockResolvedValueOnce({
      link: { ...resolved.link, originalUrl: OTHER_SHORT_URL },
      resolution: { status: 'resolved' },
    });

    const response = await save(OTHER_SHORT_URL);
    const body = await response.json() as { sourceId: string; duplicate: boolean };
    expect(response.status).toBe(201);
    expect(body.sourceId).not.toBe('src_bob_post');
    expect(body.duplicate).toBe(false);
    expect(await readCell("SELECT count(*) FROM sources WHERE type = 'url'", [])).toBe(2);
  });
});
