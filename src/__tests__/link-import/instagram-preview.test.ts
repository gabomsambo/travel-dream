/** @jest-environment node */
import fs from 'node:fs';
import path from 'node:path';
import {
  createInstagramPreviewProvider,
  createInstagramShareResolver,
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
  const shareCache = new Map<string, { kind?: string; postId?: string; reason?: string }>();
  const loginWalls = new Set<string>();
  let breakerOpen = false;
  const guardrails = {
    cache,
    shareCache,
    loginWalls,
    getCache: jest.fn(async (id: string) => cache.get(id)),
    setCache: jest.fn(async (id: string, entry: { details?: object; reason?: string }) => { cache.set(id, entry); }),
    getShareCache: jest.fn(async (id: string) => shareCache.get(id)),
    setShareCache: jest.fn(async (id: string, entry: { kind?: string; postId?: string; reason?: string }) => {
      shareCache.set(id, entry);
    }),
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
    shareCache: Map<string, { kind?: string; postId?: string; reason?: string }>;
    loginWalls: Set<string>;
    openBreaker: jest.Mock;
    clearBreaker: jest.Mock;
    recordLoginWall: jest.Mock;
    reserveRequestSlot: jest.Mock;
    releaseRequestSlot: jest.Mock;
  };
  return { guardrails, cache, shareCache };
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
    ['post.html', 'POSTfixture1', {
      caption: '1,204 likes, 22 comments - lisbonbites on May 4, 2026: "Try the custard tart in Alfama. Save this for your Lisbon trip! #lisbon #food".',
      title: 'Lisbon food spots on Instagram: "Try the custard tart in Alfama."',
      author: 'Lisbon Bites',
      authorHandle: 'lisbonbites',
    }],
    ['reel.html', 'REELfixture1', {
      caption: '851 likes, 9 comments - coastwalks on April 2, 2026: "A quiet trail above the sea near Sintra."',
      title: 'Sintra coast walk on Instagram: "A quiet trail above the sea."',
      author: 'Coast Walks',
      authorHandle: 'coastwalks',
    }],
    ['carousel.html', 'CAROUSELfixture1', {
      caption: '3,101 likes, 47 comments - cityframes on March 8, 2026: "Six corners to save for later: Casa Batlló, Park Güell, and more. #barcelona".',
      title: 'Barcelona architecture guide on Instagram: "Six corners to save for later."',
      author: 'City Frames',
      authorHandle: 'cityframes',
    }],
  ])('parses %s into stable extraction details without persisting image URLs', async (fixture, postId, expected) => {
    const fetcher = jest.fn(async () => response(html(fixture)));
    const { provider, guardrails, cache } = setup(fetcher);
    const route = fixture === 'reel.html' ? 'reel' : 'p';
    const result = await provider.getDetails(link(`https://www.instagram.com/${route}/${postId}/`), { userId: 'alice' });

    expect(result).toEqual({ details: expected });
    const [url, init] = fetcher.mock.calls[0] as unknown as [URL, RequestInit];
    expect(String(url)).toBe(`https://www.instagram.com/${route}/${postId}/`);
    expect(init.redirect).toBe('manual');
    expect(init.headers).toMatchObject({ 'user-agent': 'TravelDreamLinkPreview/1.0 (+https://tabidreams.com)' });
    expect(init.headers).not.toHaveProperty('cookie');
    expect(guardrails.setCache).toHaveBeenCalledWith(postId, { details: expected }, INSTAGRAM_PREVIEW_CACHE_TTLS.positive);
    expect(JSON.stringify(cache.get(postId))).not.toContain('cdninstagram.com');
  });

  it('maps creator, handle, caption and title from the Open Graph fixture', async () => {
    const fetcher = jest.fn(async () => response(html('post.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toEqual({
      details: {
        caption: expect.stringContaining('Try the custard tart in Alfama'),
        title: expect.stringContaining('Lisbon food spots'),
        author: 'Lisbon Bites',
        authorHandle: 'lisbonbites',
      },
    });
  });

  it('does not read an author handle from a caption body dash phrase', async () => {
    const fetcher = jest.fn(async () => response(html('post-caption-dash.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toEqual({
      details: {
        caption: 'Sunset at the pier - Praia on the coast. #portugal',
        title: 'Jane Doe on Instagram: "Sunset at the pier."',
        author: 'Jane Doe',
      },
    });
  });

  it('reads the author handle from the likes/comments meta prefix', async () => {
    const fetcher = jest.fn(async () => response(html('post-meta-prefix.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toEqual({
      details: {
        caption: '1,204 likes, 22 comments - janedoe on May 4, 2026: "Sunset at the pier. #portugal"',
        title: 'Jane Doe on Instagram: "Sunset at the pier."',
        author: 'Jane Doe',
        authorHandle: 'janedoe',
      },
    });
  });

  it('does not read an author handle from a caption body dash phrase in the title', async () => {
    const fetcher = jest.fn(async () => response(html('post-caption-dash-title.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toEqual({
      details: {
        caption: 'Sunset at the pier - Praia on the coast. #portugal',
        title: 'Jane Doe on Instagram: "Sunset - Praia on the coast."',
        author: 'Jane Doe',
      },
    });
  });

  it('reads the meta prefix handle even when the title contains a caption dash', async () => {
    const fetcher = jest.fn(async () => response(html('post-meta-prefix-dash-title.html')));
    const { provider } = setup(fetcher);
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toEqual({
      details: {
        caption: '1,204 likes, 22 comments - janedoe on May 4, 2026: "Sunset at the pier. #portugal"',
        title: 'Jane Doe on Instagram: "Sunset - Praia on the coast."',
        author: 'Jane Doe',
        authorHandle: 'janedoe',
      },
    });
  });

  it('uses the shortcode cache across users', async () => {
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

  it.each(['login-og-title.html', 'login-twitter-title.html', 'login-twitter-login-title.html'])(
    'blocks a login document whose %s metadata would otherwise parse as details',
    async (fixture) => {
      const { provider, guardrails, cache } = setup(jest.fn(async () => response(html(fixture))));
      await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
      expect(guardrails.recordLoginWall).toHaveBeenCalledWith('POSTfixture1');
      expect(cache.get('POSTfixture1')).toEqual({ reason: 'blocked' });
      expect(guardrails.setCache).not.toHaveBeenCalledWith(
        'POSTfixture1',
        { details: expect.anything() },
        INSTAGRAM_PREVIEW_CACHE_TTLS.positive,
      );
    },
  );

  it('treats a page with parsed details as a success even when its body says to log in', async () => {
    const { provider, guardrails, cache } = setup(jest.fn(async () => response(html('login-with-preview.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({
      details: expect.objectContaining({ authorHandle: 'lisbonbites' }),
    });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(guardrails.recordLoginWall).not.toHaveBeenCalled();
    expect(cache.get('POSTfixture1')).toEqual({
      details: expect.objectContaining({ authorHandle: 'lisbonbites' }),
    });
  });

  it('treats a page with parsed details as a success even when its body has challenge wording', async () => {
    const { provider, guardrails } = setup(jest.fn(async () => response(html('post-with-challenge-text.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({
      details: expect.objectContaining({ authorHandle: 'lisbonbites' }),
    });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(guardrails.recordLoginWall).not.toHaveBeenCalled();
  });

  it('negative-caches one challenge-text page without opening the shared breaker', async () => {
    const { provider, guardrails, cache } = setup(jest.fn(async () => response(html('challenge-body.html'))));
    await expect(provider.getDetails(link(), { userId: 'alice' })).resolves.toMatchObject({ empty: true, reason: 'blocked' });
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(guardrails.recordLoginWall).toHaveBeenCalledWith('POSTfixture1');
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

  it('flags the login and challenge redirects without reading a body', async () => {
    const loginFetcher = jest.fn(async () => response(null, 302, { location: '/accounts/login/?next=%2Fp%2FPOSTfixture1%2F' }));
    await expect(inspectInstagramPreview('https://www.instagram.com/p/POSTfixture1/', loginFetcher))
      .resolves.toEqual({ status: 302, loginWall: true, parsed: false });

    const challengeFetcher = jest.fn(async () => response(null, 302, { location: 'https://www.instagram.com/challenge/?next=%2F' }));
    await expect(inspectInstagramPreview('https://www.instagram.com/p/POSTfixture1/', challengeFetcher))
      .resolves.toEqual({ status: 302, loginWall: true, parsed: false });

    const postRedirect = jest.fn(async () => response(null, 301, { location: 'https://www.instagram.com/p/POSTfixture2/' }));
    await expect(inspectInstagramPreview('https://www.instagram.com/p/POSTfixture1/', postRedirect))
      .resolves.toEqual({ status: 301, loginWall: false, parsed: false });
  });
});

describe('Instagram share-link resolution', () => {
  const shareLink = () => link('https://www.instagram.com/share/reel/BAMyqDSZOKl/?igsh=abc123');

  function resolver(fetcher: typeof fetch, enabled = true) {
    const { guardrails, shareCache } = guardrailStub();
    const hasDailyAllowance = jest.fn(async () => true);
    const chargeDailyRequest = jest.fn(async () => true);
    const resolve = createInstagramShareResolver({
      enabled: () => enabled,
      getGuardrails: () => guardrails,
      hasDailyAllowance,
      chargeDailyRequest,
      fetcher,
      sleep: jest.fn(async () => undefined),
      now: () => 1_800_000_000_000,
    });
    return { resolve, guardrails, shareCache, hasDailyAllowance, chargeDailyRequest };
  }

  it('follows the same-host share redirect and uses the final post shortcode, not the share token', async () => {
    const fetcher = jest.fn(async () => response(null, 302, {
      location: 'https://www.instagram.com/reel/DLHx_WNoXoY/?igsh=abc123',
    }));
    const { resolve, guardrails } = resolver(fetcher);
    const result = await resolve(shareLink(), { userId: 'alice' });

    expect(result).toMatchObject({
      resolution: { status: 'resolved' },
      link: expect.objectContaining({
        platform: 'instagram',
        kind: 'instagram-reel',
        postId: 'DLHx_WNoXoY',
        canonicalUrl: 'https://www.instagram.com/reel/DLHx_WNoXoY/',
        originalUrl: 'https://www.instagram.com/share/reel/BAMyqDSZOKl/',
        needsResolution: false,
      }),
    });
    // The destination is classified from the Location header; the post page itself is not fetched.
    expect(fetcher).toHaveBeenCalledTimes(1);
    const [url, init] = fetcher.mock.calls[0] as unknown as [string, RequestInit];
    expect(String(url)).toBe('https://www.instagram.com/share/reel/BAMyqDSZOKl/');
    expect(init.redirect).toBe('manual');
    expect(guardrails.reserveRequestSlot).toHaveBeenCalledTimes(1);
  });

  it('follows a chain of share hops and resolves a profile-scoped post destination', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce(response(null, 301, { location: '/share/p/BAnextHop12/' }))
      .mockResolvedValueOnce(response(null, 302, { location: '/gencat/p/CQdSTP1CJ5z/' }));
    const { resolve } = resolver(fetcher as unknown as typeof fetch);
    await expect(resolve(link('https://instagr.am/share/BAMyqDSZOKl'), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'resolved' },
      link: { kind: 'instagram-post', postId: 'CQdSTP1CJ5z' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
  });

  it('makes no request while the reader switch is off', async () => {
    const fetcher = jest.fn();
    const { resolve } = resolver(fetcher, false);
    await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'unresolved', error: 'disabled' },
      link: { kind: 'instagram-share', needsResolution: true },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('stays unresolved on login, off-host and non-redirect answers, and opens the breaker on a challenge', async () => {
    const login = resolver(jest.fn(async () => response(null, 302, { location: '/accounts/login/?next=x' })));
    await expect(login.resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({ resolution: { status: 'unresolved', error: 'not-canonical' } });
    expect(login.guardrails.openBreaker).not.toHaveBeenCalled();

    const offHost = resolver(jest.fn(async () => response(null, 302, { location: 'https://attacker.example/reel/DLHx_WNoXoY/' })));
    await expect(offHost.resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({ resolution: { status: 'unresolved', error: 'invalid-redirect' } });

    const shell = resolver(jest.fn(async () => response('<title>Instagram</title>', 200)));
    await expect(shell.resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'unresolved', error: 'not-canonical' },
      link: { kind: 'instagram-share' },
    });

    const challenge = resolver(jest.fn(async () => response(null, 302, { location: '/challenge/' })));
    await expect(challenge.resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({ resolution: { status: 'unresolved' } });
    expect(challenge.guardrails.openBreaker).toHaveBeenCalledTimes(1);
  });

  it('does not fetch while the breaker is open and leaves other links alone', async () => {
    const fetcher = jest.fn();
    const { resolve, guardrails } = resolver(fetcher);
    await guardrails.openBreaker();
    await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({ resolution: { status: 'unresolved' } });
    await expect(resolve(link('https://www.instagram.com/p/POSTfixture1/'), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'not-needed' },
    });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it('charges one daily read for a multi-hop resolution', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce(response(null, 301, { location: '/share/p/BAnextHop12/' }))
      .mockResolvedValueOnce(response(null, 302, { location: '/p/CQdSTP1CJ5z/' }));
    const { resolve, hasDailyAllowance, chargeDailyRequest } = resolver(fetcher as unknown as typeof fetch);
    await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'resolved' },
    });
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(hasDailyAllowance).toHaveBeenCalledTimes(1);
    expect(chargeDailyRequest).toHaveBeenCalledTimes(1);
  });

  it('leaves the link unresolved without fetching when the daily allowance is spent or unreadable', async () => {
    for (const allowance of [false, 'unreadable'] as const) {
      const fetcher = jest.fn();
      const { guardrails } = guardrailStub();
      const chargeDailyRequest = jest.fn(async () => true);
      const resolve = createInstagramShareResolver({
        enabled: () => true,
        getGuardrails: () => guardrails,
        hasDailyAllowance: jest.fn(async () => allowance),
        chargeDailyRequest,
        fetcher,
        sleep: jest.fn(async () => undefined),
        now: () => 1_800_000_000_000,
      });
      await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
        resolution: { status: 'unresolved' },
      });
      expect(fetcher).not.toHaveBeenCalled();
      expect(chargeDailyRequest).not.toHaveBeenCalled();
      expect(guardrails.reserveRequestSlot).not.toHaveBeenCalled();
    }
  });

  it('serves a repeated share from the resolution cache without a request or allowance charge', async () => {
    const fetcher = jest.fn(async () => response(null, 302, { location: '/reel/DLHx_WNoXoY/' }));
    const { resolve, guardrails, hasDailyAllowance, chargeDailyRequest } = resolver(fetcher);
    const first = await resolve(shareLink(), { userId: 'alice' });
    const second = await resolve(shareLink(), { userId: 'alice' });

    expect(first).toMatchObject({
      resolution: { status: 'resolved' },
      link: { kind: 'instagram-reel', postId: 'DLHx_WNoXoY' },
    });
    expect(second).toMatchObject({
      resolution: { status: 'resolved' },
      link: { kind: 'instagram-reel', postId: 'DLHx_WNoXoY' },
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
    expect(hasDailyAllowance).toHaveBeenCalledTimes(1);
    expect(chargeDailyRequest).toHaveBeenCalledTimes(1);
    expect(guardrails.reserveRequestSlot).toHaveBeenCalledTimes(1);
    expect(guardrails.releaseRequestSlot).toHaveBeenCalledWith('slot-1');
  });

  it('records a login redirect during resolution against the share token without opening the breaker', async () => {
    const { resolve, guardrails, shareCache } = resolver(
      jest.fn(async () => response(null, 302, { location: '/accounts/login/?next=%2Fshare%2F' })),
    );
    await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'unresolved', error: 'not-canonical' },
    });
    expect(guardrails.recordLoginWall).toHaveBeenCalledWith('BAMyqDSZOKl');
    expect(guardrails.openBreaker).not.toHaveBeenCalled();
    expect(shareCache.get('BAMyqDSZOKl')).toEqual({ reason: 'blocked' });
  });

  it('releases the leased slot when a guardrail write fails after the request', async () => {
    const { resolve, guardrails } = resolver(
      jest.fn(async () => response(null, 302, { location: '/challenge/' })),
    );
    guardrails.openBreaker.mockRejectedValueOnce(new Error('redis down'));
    await expect(resolve(shareLink(), { userId: 'alice' })).resolves.toMatchObject({
      resolution: { status: 'unresolved', error: 'fetch-failed' },
    });
    expect(guardrails.releaseRequestSlot).toHaveBeenCalledWith('slot-1');
  });

  it('releases the resolver slot so the following preview read reserves its own', async () => {
    const fetcher = jest.fn()
      .mockResolvedValueOnce(response(null, 302, { location: 'https://www.instagram.com/reel/REELfixture1/?igsh=abc123' }))
      .mockResolvedValueOnce(response(html('reel.html')));
    const { guardrails } = guardrailStub();
    let held: string | null = null;
    let leases = 0;
    (guardrails.reserveRequestSlot as jest.Mock).mockImplementation(async () => {
      if (held) return null;
      leases += 1;
      held = `slot-${leases}`;
      return held;
    });
    (guardrails.releaseRequestSlot as jest.Mock).mockImplementation(async () => { held = null; });
    const hasDailyAllowance = jest.fn(async () => true);
    const chargeDailyRequest = jest.fn(async () => true);
    const resolve = createInstagramShareResolver({
      enabled: () => true,
      getGuardrails: () => guardrails,
      hasDailyAllowance,
      chargeDailyRequest,
      fetcher,
      sleep: jest.fn(async () => undefined),
      now: () => 1_800_000_000_000,
    });
    const provider = createInstagramPreviewProvider({
      enabled: () => true,
      getGuardrails: () => guardrails,
      hasDailyAllowance,
      chargeDailyRequest,
      fetcher,
      sleep: jest.fn(async () => undefined),
      random: () => 0,
      now: () => 1_800_000_000_000,
    });

    const resolved = await resolve(shareLink(), { userId: 'alice' });
    expect(held).toBeNull();
    await expect(provider.getDetails(resolved.link, {
      userId: 'alice',
      waitForSlot: true,
    })).resolves.toMatchObject({
      details: expect.objectContaining({ authorHandle: 'coastwalks' }),
    });

    expect(guardrails.reserveRequestSlot).toHaveBeenCalledTimes(2);
    expect(guardrails.releaseRequestSlot).toHaveBeenCalledWith('slot-1');
    expect(fetcher).toHaveBeenCalledTimes(2);
    expect(held).toBe('slot-2');
  });

  it('serializes concurrent Instagram reads on the app-wide slot', async () => {
    const { guardrails } = guardrailStub();
    let held: string | null = null;
    let leases = 0;
    (guardrails.reserveRequestSlot as jest.Mock).mockImplementation(async () => {
      if (held) return null;
      leases += 1;
      held = `slot-${leases}`;
      return held;
    });
    (guardrails.releaseRequestSlot as jest.Mock).mockImplementation(async () => { held = null; });
    let releaseFetch: () => void = () => undefined;
    const fetchGate = new Promise<void>((resolve) => { releaseFetch = resolve; });
    const fetcher = jest.fn(async () => {
      await fetchGate;
      return response(html('post.html'));
    });
    const provider = createInstagramPreviewProvider({
      enabled: () => true,
      getGuardrails: () => guardrails,
      hasDailyAllowance: jest.fn(async () => true),
      chargeDailyRequest: jest.fn(async () => true),
      fetcher,
      sleep: jest.fn(async () => undefined),
      random: () => 0,
      now: () => 1_800_000_000_000,
    });

    const firstRead = provider.getDetails(link(), { userId: 'alice' });
    const secondRead = provider.getDetails(link(), { userId: 'alice' });
    await expect(secondRead).resolves.toMatchObject({ reason: 'throttled' });
    releaseFetch();
    await expect(firstRead).resolves.toMatchObject({
      details: expect.objectContaining({ authorHandle: 'lisbonbites' }),
    });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });
});
