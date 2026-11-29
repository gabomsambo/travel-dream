/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import {
  createInstagramPreviewProvider,
  inspectInstagramPreview,
} from '@/lib/link-import/providers/instagram-preview';
import {
  INSTAGRAM_PREVIEW_CACHE_TTLS,
  type InstagramPreviewGuardrails,
} from '@/lib/link-import/instagram-preview-guardrails';
import { parseSocialLink } from '@/lib/link-import/url';

const fixtures = path.join(process.cwd(), 'src/__tests__/fixtures/instagram');
const html = (name: string) => fs.readFileSync(path.join(fixtures, name), 'utf8');

function response(body: string | null, status = 200, headers: Record<string, string> = {}): Response {
  const bytes = new TextEncoder().encode(body ?? '');
  let read = false;
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: {
      get: (name: string) => {
        if (name.toLowerCase() === 'content-length') return String(bytes.byteLength);
        return headers[name.toLowerCase()] ?? null;
      },
    },
    body: body === null ? null : {
      getReader: () => ({
        read: async () => {
          if (read) return { done: true, value: undefined };
          read = true;
          return { done: false, value: bytes };
        },
        cancel: async () => undefined,
      }),
    },
  } as unknown as Response;
}

function link(url = 'https://www.instagram.com/p/POSTfixture1/') {
  const parsed = parseSocialLink(url);
  if (!parsed.supported) throw new Error('Invalid test link');
  return parsed.link;
}

function guardrailStub() {
  const cache = new Map<string, { details?: object; reason?: string }>();
  const loginWalls = new Set<string>();
  let breakerOpen = false;
  const guardrails = {
    cache,
    loginWalls,
    getCache: jest.fn(async (id: string) => cache.get(id)),
    setCache: jest.fn(async (id: string, entry: { details?: object; reason?: string }) => { cache.set(id, entry); }),
    isBreakerOpen: jest.fn(async () => breakerOpen),
    openBreaker: jest.fn(async () => { breakerOpen = true; return 15 * 60_000; }),
    clearBreaker: jest.fn(async () => { breakerOpen = false; loginWalls.clear(); }),
    recordLoginWall: jest.fn(async (id: string) => {
      loginWalls.add(id);
      return loginWalls.size;
    }),
    reserveRequestSlot: jest.fn(async () => 'slot-1'),
    releaseRequestSlot: jest.fn(async () => undefined),
  } as unknown as InstagramPreviewGuardrails & {
    cache: Map<string, { details?: object; reason?: string }>;
    loginWalls: Set<string>;
    openBreaker: jest.Mock;
    clearBreaker: jest.Mock;
    recordLoginWall: jest.Mock;
    reserveRequestSlot: jest.Mock;
    releaseRequestSlot: jest.Mock;
  };
  return { guardrails, cache };
}

function setup(fetcher: typeof fetch, options: { enabled?: boolean; daily?: boolean } = {}) {
  const { guardrails, cache } = guardrailStub();
  const hasDailyAllowance = jest.fn(async () => options.daily ?? true);
  const chargeDailyRequest = jest.fn(async () => options.daily ?? true);
  const provider = createInstagramPreviewProvider({
    enabled: () => options.enabled ?? true,
    getGuardrails: () => guardrails,
    hasDailyAllowance,
    chargeDailyRequest,
    fetcher,
    sleep: jest.fn(async () => undefined),
    random: () => 0,
    now: () => 1_800_000_000_000,
  });
  return { provider, guardrails, cache, hasDailyAllowance, chargeDailyRequest };
}

describe('Instagram preview provider', () => {
  it.each([
    ['post.html', 'POSTfixture1'],
    ['reel.html', 'REELfixture1'],
    ['carousel.html', 'CAROUSELfixture1'],
  ])('parses %s into stable extraction details and a transient preview image', async (fixture, postId) => {
    const fetcher = jest.fn(async () => response(html(fixture)));
    const { provider, guardrails, cache } = setup(fetcher);
    const route = fixture === 'reel.html' ? 'reel' : 'p';
    const result = await provider.getDetails(link(`https://www.instagram.com/${route}/${postId}/`), { userId: 'alice' });

    expect(result).toMatchObject({ details: { caption: expect.any(String), title: expect.any(String), author: expect.any(String), authorHandle: expect.any(String) } });
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`https://www.instagram.com/${route}/${postId}/`);
    expect(init.redirect).toBe('manual');
    expect(init.headers).toMatchObject({ 'user-agent': 'TravelDreamLinkPreview/1.0 (+https://tabidreams.com)' });
    expect(init.headers).not.toHaveProperty('cookie');
    expect(guardrails.setCache).toHaveBeenCalledWith(postId, { details: expect.any(Object) }, INSTAGRAM_PREVIEW_CACHE_TTLS.positive);
    expect(JSON.stringify(cache.get(postId))).not.toContain('cdninstagram.com');
    expect(JSON.stringify(result)).toContain('cdninstagram.com');
  });

  it('maps creator, handle, caption and title from the Open Graph fixture', async () => {
    const fetcher = jest.fn(async () => response(html('post.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({
      details: {
        caption: expect.stringContaining('Try the custard tart in Alfama'),
        title: expect.stringContaining('Lisbon food spots'),
        author: 'Lisbon Bites',
        authorHandle: 'lisbonbites',
      },
      transient: { previewImageUrl: expect.stringContaining('preview-post.jpg') },
    });
  });

  it('uses the shortcode cache and never stores the signed preview-image URL', async () => {
    const fetcher = jest.fn(async () => response(html('post.html')));
    const { provider, cache } = setup(fetcher);
    await provider.getDetails(link(), { userId: 'alice' });
    await provider.getDetails(link(), { userId: 'bob' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(cache.get('POSTfixture1')).toEqual(expect.objectContaining({ details: expect.objectContaining({ authorHandle: 'lisbonbites' }) }));
    expect(JSON.stringify(cache.get('POSTfixture1'))).not.toContain('oe=');
  });

  it('negative-caches one login wall without opening the shared breaker', async () => {
    const { provider, guardrails, cache } = setup(jest.fn(async () => response(html('login-wall.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(guardrails.recordLoginWall).toHaveBeenCalledWith('POSTfixture1');
    expect(cache.get('POSTfixture1')).toEqual({ reason: 'blocked' });
  });

  it('blocks the live login document instead of caching its signup description as the caption', async () => {
    const { provider, guardrails, cache } = setup(jest.fn(async () => response(html('login-document.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(cache.get('POSTfixture1')).toEqual({ reason: 'blocked' });
    expect(guardrails.setCache).not.toHaveBeenCalledWith(
      'POSTfixture1',
      { details: expect.anything() },
      INSTAGRAM_PREVIEW_CACHE_TTLS.positive,
    );
  });

  it('does not follow a redirect onto the login page and keeps the breaker closed', async () => {
    const fetcher = jest.fn(async () => response(null, 302, { location: '/accounts/login/' }));
    const { provider, guardrails } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
  });

  it('opens the breaker on a redirect onto the challenge page', async () => {
    const fetcher = jest.fn(async () => response(null, 302, { location: '/challenge/?next=%2F' }));
    const { provider, guardrails } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(guardrails.openBreaker).toHaveBeenCalledTimes(1);
  });

  it('opens the shared breaker once login walls hit distinct posts', async () => {
    const fetcher = jest.fn(async () => response(html('login-wall.html')));
    const { provider, guardrails } = setup(fetcher);
    await provider.getDetails(link('https://www.instagram.com/p/POSTfixture1/'), { userId: 'alice' });
    await provider.getDetails(link('https://www.instagram.com/p/POSTfixture2/'), { userId: 'alice' });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    await provider.getDetails(link('https://www.instagram.com/p/POSTfixture3/'), { userId: 'alice' });
    expect(guardrails.openBreaker).toHaveBeenCalledTimes(1);
  });

  it('does not count the same post as several login walls', async () => {
    const fetcher = jest.fn(async () => response(html('login-wall.html')));
    const { provider, guardrails } = setup(fetcher);
    for (let attempt = 0; attempt < 3; attempt += 1) {
      await provider.getDetails(link('https://www.instagram.com/p/POSTfixture1/'), { userId: 'alice', forceRefresh: true });
    }
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
  });

  it('does not invent an author from the generic Instagram title on a login page', async () => {
    const { provider, guardrails, cache } = setup(jest.fn(async () => response(html('login-title.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(cache.get('POSTfixture1')).toEqual({ reason: 'blocked' });
  });

  it('treats 404 as a gone post and 429 as a blocked page', async () => {
    const gone = setup(jest.fn(async () => response(html('not-found.html'), 404)));
    await expect(gone.provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'gone' });
    expect(gone.guardrails.setCache).toHaveBeenCalledWith('POSTfixture1', { reason: 'gone' }, INSTAGRAM_PREVIEW_CACHE_TTLS.gone);

    const blocked = setup(jest.fn(async () => response(html('rate-limited.html'), 429)));
    await expect(blocked.provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(blocked.guardrails.openBreaker).toHaveBeenCalledTimes(1);
  });

  it('honors the off-by-default switch, global slot, daily cap, and missing guardrails', async () => {
    const original = process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED;
    delete process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED;
    const neverFetch = jest.fn();
    await expect(createInstagramPreviewProvider({ fetcher: neverFetch }).getDetails(link(), { userId: 'alice' }))
      .resolves.toMatchObject({ empty: true, reason: 'disabled' });
    expect(neverFetch).not.toHaveBeenCalled();
    if (original === undefined) delete process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED;
    else process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED = original;

    const throttled = setup(jest.fn(), { enabled: true });
    throttled.guardrails.reserveRequestSlot.mockResolvedValue(null);
    await expect(throttled.provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ reason: 'throttled' });
    expect(throttled.chargeDailyRequest).not.toHaveBeenCalled();

    const spent = setup(jest.fn(), { enabled: true, daily: false });
    await expect(spent.provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ reason: 'daily_limit' });

    const noSafety = createInstagramPreviewProvider({ enabled: () => true, getGuardrails: () => null, fetcher: neverFetch });
    await expect(noSafety.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ reason: 'safety_unavailable' });
    expect(neverFetch).not.toHaveBeenCalled();
  });

  it('rejects redirects outside Instagram without following them', async () => {
    const fetcher = jest.fn(async () => response(null, 302, { location: 'https://attacker.example/collect' }));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'unavailable' });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});

describe('Instagram diagnostic inspection', () => {
  it('reports only status and parse/login flags without caching', async () => {
    const fetcher = jest.fn(async () => response(html('reel.html')));
    await expect(inspectInstagramPreview('https://www.instagram.com/reel/REELfixture1/', fetcher))
      .resolves.toEqual({ status: 200, loginWall: false, parsed: true });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it('recognizes a login wall and refuses a non-Instagram host', async () => {
    const fetcher = jest.fn(async () => response(html('login-wall.html')));
    await expect(inspectInstagramPreview('https://www.instagram.com/p/POSTfixture1/', fetcher))
      .resolves.toEqual({ status: 200, loginWall: true, parsed: false });
    await expect(inspectInstagramPreview('https://www.instagram.com/p/POSTfixture1/', jest.fn(async () => response(html('login-document.html')))))
      .resolves.toEqual({ status: 200, loginWall: true, parsed: false });
    await expect(inspectInstagramPreview('https://example.com/p/POSTfixture1/', fetcher))
      .resolves.toEqual({ status: null, loginWall: false, parsed: false });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
