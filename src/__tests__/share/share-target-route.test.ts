/**
 * @jest-environment node
 *
 * GET and POST /share-target — the PWA share target — against the real handler
 * and a real SQLite file. The fixture import must stay first.
 */
import { ALICE, BOB, assertLocalDatabase, readCell, resetTenantFixture, useUniqueUuids } from '../helpers/tenant-fixture';

// jest.setup.js replaces the global Response with a shim that drops a Headers
// object's entries, so NextResponse.redirect's Location would be lost. The route
// only ever answers with a redirect or a small JSON rejection; this stand-in
// keeps status and Location.
jest.mock('next/server', () => {
  const actual = jest.requireActual('next/server');
  return {
    ...actual,
    after: jest.fn((callback: () => Promise<void>) => { void callback(); }),
    NextResponse: {
      redirect: (url: URL | string, status = 307) => ({ status, headers: new Headers({ location: String(url) }) }),
      json: (body: unknown, init?: { status?: number }) => ({
        status: init?.status ?? 200,
        headers: new Headers(),
        body,
      }),
    },
  };
});
jest.mock('@/lib/auth-helpers', () => ({ getCurrentUser: jest.fn() }));
jest.mock('@/lib/mass-upload/dispatch', () => ({
  dispatchProcessors: jest.fn().mockResolvedValue({ spawned: 0 }),
}));
jest.mock('@/lib/link-import/resolve-short-link', () => ({ resolveSocialShortLink: jest.fn() }));
jest.mock('@/lib/link-import/details', () => ({
  enrichLinkDetails: jest.fn().mockResolvedValue({ details: {}, providers: [] }),
}));
jest.mock('@/lib/rate-limit', () => ({
  ...jest.requireActual('@/lib/rate-limit'),
  checkRateLimit: jest.fn(),
}));

import { getCurrentUser } from '@/lib/auth-helpers';
import { checkRateLimit } from '@/lib/rate-limit';
import { enrichLinkDetails } from '@/lib/link-import/details';

const POST_URL = 'https://www.instagram.com/p/C8abcDEFghi/';

function route() {
  return require('@/app/(app)/share-target/route') as {
    GET: (request: Request) => Promise<Response>;
    POST: (request: Request) => Promise<Response>;
  };
}

function routeForPath(path: string) {
  return path === '/share-target/app'
    ? require('@/app/(app)/share-target/app/route') as { GET: (request: Request) => Promise<Response> }
    : route()
}

function makeRequest(url: string, options: { method?: string; headers?: Record<string, string>; body?: string } = {}) {
  return new (global as unknown as { Request: new (u: string, o: unknown) => Request }).Request(url, options);
}

function answer(response: Response) {
  const location = response.headers.get('location') ?? '';
  return { status: response.status, location: location ? new URL(location) : null };
}

/** Open the GET route with realistic Fetch Metadata for the selected caller. */
async function open(
  query: Record<string, string>,
  secFetchSite: string | null = 'none',
  secFetchMode?: string,
  referer?: string,
  path = '/share-target',
) {
  const url = `https://tabi.test${path}?${new URLSearchParams(query).toString()}`;
  const headers: Record<string, string> = secFetchSite === null ? {} : { 'sec-fetch-site': secFetchSite };
  if (secFetchMode) headers['sec-fetch-mode'] = secFetchMode;
  if (referer) headers.referer = referer;
  return answer(await routeForPath(path).GET(makeRequest(url, { headers })));
}

async function openInstalled(query: Record<string, string>, site: string | null = 'same-origin', mode = 'navigate') {
  return open(query, site, mode, undefined, '/share-target/app');
}

/** The confirm page's "Save to Inbox" button: a same-origin form POST. */
async function confirm(query: Record<string, string>, headers: Record<string, string> = { 'sec-fetch-site': 'same-origin' }) {
  const request = makeRequest('https://tabi.test/share-target', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded', ...headers },
    body: new URLSearchParams(query).toString(),
  });
  const form = new FormData();
  for (const [key, value] of Object.entries(query)) form.append(key, value);
  Object.defineProperty(request, 'formData', { value: async () => form });
  return answer(await route().POST(request));
}

async function aliceLinkCount(): Promise<number> {
  return Number(await readCell(`SELECT COUNT(*) FROM sources WHERE user_id = ? AND type = 'url'`, [ALICE.id]));
}

describe('GET /share-target', () => {
  beforeAll(async () => {
    assertLocalDatabase();
    useUniqueUuids();
  });

  beforeEach(async () => {
    await resetTenantFixture();
    jest.clearAllMocks();
    (getCurrentUser as jest.Mock).mockResolvedValue(ALICE);
    (checkRateLimit as jest.Mock).mockResolvedValue({ success: true, limit: 30, remaining: 29, reset: 0 });
  });

  it('saves the link Android puts in `text` and lands on it in the Inbox', async () => {
    const res = await openInstalled({ title: 'Cool cafe', text: `Cool cafe ${POST_URL}`, url: '' });

    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    const sourceId = res.location?.searchParams.get('link') ?? '';
    expect(res.location?.hash).toBe(`#link-${sourceId}`);
    expect(await readCell('SELECT user_id FROM sources WHERE id = ?', [sourceId])).toBe(ALICE.id);
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [sourceId])).toBe(POST_URL);
  });

  it('registers a path marker and accepts Chrome-shaped GET shares without a query marker', async () => {
    const { default: manifest } = require('@/app/manifest') as { default: () => { share_target?: { action?: string } } };
    expect(manifest().share_target?.action).toBe('/share-target/app');

    const res = await openInstalled({ title: 'Saved post', text: POST_URL, url: '' });
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    expect(await aliceLinkCount()).toBe(1);
  });

  it('keeps the plain share path on the confirmation page for old installs', async () => {
    const res = await open({ text: POST_URL }, 'same-origin', 'navigate');
    expect(res.location?.pathname).toBe('/share-target/confirm');
    expect(await aliceLinkCount()).toBe(0);
  });

  it('reads `url` when the browser fills it', async () => {
    const res = await openInstalled({ url: POST_URL });
    expect(res.location?.searchParams.get('shared')).toBe('saved');
  });

  it('saves a marked installed-app document navigation directly', async () => {
    const res = await open({ src: 'pwa', text: POST_URL }, 'same-origin', 'navigate');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    expect(await aliceLinkCount()).toBe(1);
  });

  it('says "already saved" for a post that is already in the Inbox', async () => {
    const first = await openInstalled({ url: POST_URL });
    const second = await openInstalled({ text: POST_URL });
    expect(second.location?.searchParams.get('shared')).toBe('duplicate');
    expect(second.location?.searchParams.get('link')).toBe(first.location?.searchParams.get('link'));
  });

  it('sends a signed-out visitor through login and back with the share intact', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    const before = await aliceLinkCount();
    const res = await openInstalled({ text: `see ${POST_URL}` });
    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/login');
    expect(res.location?.searchParams.get('callbackUrl')).toBe(
      `/share-target/app?${new URLSearchParams({ text: `see ${POST_URL}` }).toString()}`,
    );
    expect(await aliceLinkCount()).toBe(before);
  });

  it('saves on the return from login when the installed-app path marker is present', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValueOnce(null);
    const signedOut = await openInstalled({ text: `see ${POST_URL}` });
    expect(signedOut.location?.pathname).toBe('/login');

    (getCurrentUser as jest.Mock).mockResolvedValue(ALICE);
    const before = await aliceLinkCount();
    const res = await open(
      { text: `see ${POST_URL}` },
      'same-origin',
      'navigate',
      `https://tabi.test${signedOut.location?.pathname}${signedOut.location?.search ?? ''}`,
      '/share-target/app',
    );
    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    expect(await aliceLinkCount()).toBe(before + 1);
  });

  it.each([
    ['another site', 'cross-site'],
    ['a sibling subdomain', 'same-site'],
    ['a same-origin page', 'same-origin'],
    ['a browser that sends no fetch metadata', null],
  ])('asks for a tap instead of saving when reached from %s without the marker', async (_label, site) => {
    const before = await aliceLinkCount();
    const res = await open({ url: POST_URL }, site);
    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/share-target/confirm');
    expect(res.location?.searchParams.get('url')).toBe(POST_URL);
    expect(await aliceLinkCount()).toBe(before);
  });

  it('keeps the legacy route on confirmation even on a browser-started navigation', async () => {
    const res = await open({ url: POST_URL }, 'none');
    expect(res.location?.pathname).toBe('/share-target/confirm');
    expect(await aliceLinkCount()).toBe(0);
  });

  it.each([
    ['a cold start with no fetch metadata site', 'none'],
    ['a page of this site', 'same-origin'],
  ] as const)('saves a marked installed-app request from %s', async (_label, site) => {
    const before = await aliceLinkCount();
    const res = await openInstalled({ text: POST_URL }, site, 'navigate');
    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    expect(await aliceLinkCount()).toBe(before + 1);
  });

  it.each([
    ['another site', 'cross-site'],
    ['a sibling subdomain', 'same-site'],
    ['a browser that sends no fetch metadata', null],
  ] as const)('asks for a tap for a marked installed-app request from %s', async (_label, site) => {
    const before = await aliceLinkCount();
    const res = await openInstalled({ text: POST_URL }, site, 'navigate');
    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/share-target/confirm');
    expect(res.location?.searchParams.get('url')).toBe(POST_URL);
    expect(await aliceLinkCount()).toBe(before);
  });

  it('saves into the signed-in user\'s own Inbox only', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(BOB);
    const aliceBefore = await aliceLinkCount();
    const res = await openInstalled({ url: POST_URL });
    const sourceId = res.location?.searchParams.get('link') ?? '';
    expect(await readCell('SELECT user_id FROM sources WHERE id = ?', [sourceId])).toBe(BOB.id);
    expect(await aliceLinkCount()).toBe(aliceBefore);
  });

  it.each([
    ['nothing with a link was shared', { text: 'just words' }, 'missing'],
    ['the link is not TikTok or Instagram', { url: 'https://example.com/page' }, 'unsupported'],
  ])('lands on the Inbox with a notice when %s', async (_label, query, notice) => {
    const before = await aliceLinkCount();
    const res = await openInstalled(query);
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe(notice);
    expect(await aliceLinkCount()).toBe(before);
  });

  it('says to wait when the user is rate-limited', async () => {
    (checkRateLimit as jest.Mock).mockResolvedValue({ success: false, limit: 30, remaining: 0, reset: 0 });
    const before = await aliceLinkCount();
    const res = await openInstalled({ url: POST_URL });
    expect(res.location?.searchParams.get('shared')).toBe('busy');
    expect(checkRateLimit).toHaveBeenCalledWith(`user:${ALICE.id}`, 'share-link');
    expect(await aliceLinkCount()).toBe(before);
  });
});

describe('POST /share-target (confirm)', () => {
  beforeAll(async () => {
    assertLocalDatabase();
    useUniqueUuids();
  });

  beforeEach(async () => {
    await resetTenantFixture();
    jest.clearAllMocks();
    (getCurrentUser as jest.Mock).mockResolvedValue(ALICE);
    (checkRateLimit as jest.Mock).mockResolvedValue({ success: true, limit: 30, remaining: 29, reset: 0 });
  });

  it('saves and lands on the new link in the Inbox when the confirm form posts from this site', async () => {
    const before = await aliceLinkCount();
    const res = await confirm({ url: POST_URL });

    expect(res.status).toBe(303);
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    const sourceId = res.location?.searchParams.get('link') ?? '';
    expect(res.location?.hash).toBe(`#link-${sourceId}`);
    expect(await readCell('SELECT user_id FROM sources WHERE id = ?', [sourceId])).toBe(ALICE.id);
    expect(await readCell('SELECT uri FROM sources WHERE id = ?', [sourceId])).toBe(POST_URL);
    expect(await aliceLinkCount()).toBe(before + 1);
  });

  it('routes a shared Instagram post through preview enrichment before saving it', async () => {
    (enrichLinkDetails as jest.Mock).mockResolvedValueOnce({
      details: {
        caption: 'A quiet beach in Menorca',
        title: 'Menorca coast on Instagram',
        author: 'Island Notes',
        authorHandle: 'islandnotes',
      },
      providers: [{ provider: 'instagram-preview', status: 'ok', details: { authorHandle: 'islandnotes' }, fetchedAt: '2026-11-29T00:00:00.000Z' }],
    });

    const res = await confirm({ url: `${POST_URL}?igsh=share-token` });
    const sourceId = res.location?.searchParams.get('link') ?? '';
    expect(res.location?.searchParams.get('shared')).toBe('saved');
    expect(enrichLinkDetails).toHaveBeenCalledWith(
      expect.objectContaining({ platform: 'instagram', kind: 'instagram-post', postId: 'C8abcDEFghi' }),
      undefined,
      { userId: ALICE.id, waitForSlot: true },
    );
    expect(String(await readCell('SELECT ocr_text FROM sources WHERE id = ?', [sourceId])))
      .toContain('A quiet beach in Menorca');
  });

  it('accepts a POST that carries a matching Origin header but no fetch metadata', async () => {
    const res = await confirm({ url: POST_URL }, { origin: 'https://tabi.test' });
    expect(res.location?.pathname).toBe('/inbox');
    expect(res.location?.searchParams.get('shared')).toBe('saved');
  });

  const rejectCases: Array<[string, Record<string, string>]> = [
    ['another site', { 'sec-fetch-site': 'cross-site', origin: 'https://evil.test' }],
    ['no fetch metadata and no Origin', {}],
    ['an Origin that is not this site', { origin: 'https://evil.test' }],
  ];
  it.each(rejectCases)('does not save a confirm POST from %s', async (_label, headers) => {
    const before = await aliceLinkCount();
    const res = await confirm({ url: POST_URL }, headers);
    expect(res.status).toBe(403);
    expect(res.location).toBeNull();
    expect(await aliceLinkCount()).toBe(before);
  });

  it('sends a signed-out POST through login and saves nothing', async () => {
    (getCurrentUser as jest.Mock).mockResolvedValue(null);
    const before = await aliceLinkCount();
    const res = await confirm({ url: POST_URL });
    expect(res.location?.pathname).toBe('/login');
    expect(await aliceLinkCount()).toBe(before);
  });
});
