/** @jest-environment node */
jest.mock('next/server', () => ({ NextRequest: global.Request, NextResponse: global.Response }));
jest.mock('@/lib/link-import/instagram-preview-guardrails', () => ({ getInstagramPreviewGuardrails: jest.fn() }));
jest.mock('@/lib/link-import/providers/instagram-preview', () => ({
  INSTAGRAM_DIAGNOSTIC_POSTS: [
    'https://www.instagram.com/p/CQdSTP1CJ5z/',
    'https://www.instagram.com/reel/DLHx_WNoXoY/',
  ],
  inspectInstagramPreview: jest.fn().mockResolvedValue({ status: 200, loginWall: false, parsed: true }),
}));

import { NextRequest } from 'next/server';
import { getInstagramPreviewGuardrails } from '@/lib/link-import/instagram-preview-guardrails';
import { inspectInstagramPreview, INSTAGRAM_DIAGNOSTIC_POSTS } from '@/lib/link-import/providers/instagram-preview';
import { GET } from '@/app/api/instagram/diagnostic/route';

describe('GET /api/instagram/diagnostic', () => {
  const oldSecret = process.env.CRON_SECRET;
  const oldSwitch = process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED;

  beforeEach(() => {
    jest.clearAllMocks();
    jest.useRealTimers();
    process.env.CRON_SECRET = 'diagnostic-secret';
    process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED = 'false';
    (getInstagramPreviewGuardrails as jest.Mock).mockReturnValue({ reserveRequestSlot: jest.fn().mockResolvedValue('slot') });
    (inspectInstagramPreview as jest.Mock).mockResolvedValue({ status: 200, loginWall: false, parsed: true });
  });

  afterAll(() => {
    if (oldSecret === undefined) delete process.env.CRON_SECRET;
    else process.env.CRON_SECRET = oldSecret;
    if (oldSwitch === undefined) delete process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED;
    else process.env.INSTAGRAM_PREVIEW_FETCH_ENABLED = oldSwitch;
    jest.useRealTimers();
  });

  it('requires CRON_SECRET and performs ten spaced fixed-list probes with the reader disabled', async () => {
    const unauthorized = await GET(new NextRequest('https://tabidreams.com/api/instagram/diagnostic') as never);
    expect(unauthorized.status).toBe(401);
    expect(inspectInstagramPreview).not.toHaveBeenCalled();

    jest.useFakeTimers();
    const probeTimes: number[] = [];
    (inspectInstagramPreview as jest.Mock).mockImplementation(async () => {
      probeTimes.push(Date.now());
      return { status: 200, loginWall: false, parsed: true };
    });
    const pending = GET(new NextRequest('https://tabidreams.com/api/instagram/diagnostic', {
      headers: { authorization: 'Bearer diagnostic-secret' },
    }) as never);
    await jest.advanceTimersByTimeAsync(100_000);
    const response = await pending;
    expect(response.status).toBe(200);
    const body = await response.json() as { count: number; probes: Array<{ url: string; status: number; loginWall: boolean; parsed: boolean }> };
    expect(body.count).toBe(10);
    expect(body.probes).toHaveLength(10);
    expect(body.probes.map((probe) => probe.url)).toEqual(
      Array.from({ length: 10 }, (_, index) => INSTAGRAM_DIAGNOSTIC_POSTS[index % INSTAGRAM_DIAGNOSTIC_POSTS.length]),
    );
    expect(body.probes.every((probe) => probe.status === 200 && !probe.loginWall && probe.parsed)).toBe(true);
    expect(inspectInstagramPreview).toHaveBeenCalledTimes(10);
    expect(probeTimes).toHaveLength(10);
    for (let index = 1; index < probeTimes.length; index += 1) {
      expect(probeTimes[index] - probeTimes[index - 1]).toBeGreaterThanOrEqual(10_000);
    }
    jest.useRealTimers();
  });

  it('requires an Instagram-wide request slot before probing', async () => {
    (getInstagramPreviewGuardrails as jest.Mock).mockReturnValue({ reserveRequestSlot: jest.fn().mockResolvedValue(null) });
    jest.useFakeTimers();
    const pending = GET(new NextRequest('https://tabidreams.com/api/instagram/diagnostic', {
      headers: { authorization: 'Bearer diagnostic-secret' },
    }) as never);
    await jest.advanceTimersByTimeAsync(60_000);
    const response = await pending;
    expect(response.status).toBe(503);
    expect(inspectInstagramPreview).not.toHaveBeenCalled();
    jest.useRealTimers();
  });
});
