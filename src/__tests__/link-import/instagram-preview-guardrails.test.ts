/** @jest-environment node */
import {
  createInstagramPreviewGuardrails,
  INSTAGRAM_PREVIEW_CACHE_TTLS,
  type InstagramPreviewRedisClient,
} from '@/lib/link-import/instagram-preview-guardrails';

function redisStub(now: () => number = Date.now) {
  const values = new Map<string, { value: unknown; expiresAt?: number }>();
  const get = async <TData = unknown>(key: string): Promise<TData | null> => {
    const entry = values.get(key);
    if (!entry) return null;
    if (entry.expiresAt !== undefined && entry.expiresAt <= now()) {
      values.delete(key);
      return null;
    }
    return entry.value as TData;
  };
  const redis: InstagramPreviewRedisClient = {
    get,
    set: jest.fn(async (key: string, value: unknown, options?: { ex?: number; px?: number; nx?: boolean }) => {
      const existing = values.get(key);
      if (options?.nx && existing && (existing.expiresAt === undefined || existing.expiresAt > now())) return null;
      const ttl = options?.px ?? (options?.ex === undefined ? undefined : options.ex * 1_000);
      values.set(key, { value, ...(ttl === undefined ? {} : { expiresAt: now() + ttl }) });
      return 'OK';
    }),
    del: jest.fn(async (...keys: string[]) => keys.reduce((count, key) => count + Number(values.delete(key)), 0)),
    eval: jest.fn(async (script: string, keys: string[], args: string[]) => {
      const key = keys[0];
      if (script.includes('SADD')) {
        const existing = values.get(key);
        const live = existing && (existing.expiresAt === undefined || existing.expiresAt > now());
        const set = live ? existing.value as Set<string> : new Set<string>();
        set.add(args[0]);
        values.set(key, { value: set, expiresAt: now() + Number(args[1]) });
        return set.size;
      }
      if (values.get(key)?.value !== args[0]) return 0;
      values.delete(key);
      return 1;
    }),
  };
  return { redis, values };
}

describe('Instagram preview Upstash guardrails', () => {
  it('keeps an Instagram-specific global slot and shortcode cache', async () => {
    const { redis } = redisStub(() => 1_000_000);
    const guardrails = createInstagramPreviewGuardrails(redis, () => 1_000_000);
    const slot = await guardrails.reserveRequestSlot();
    expect(slot).toEqual(expect.any(String));
    await expect(guardrails.reserveRequestSlot()).resolves.toBeNull();
    expect(redis.set).toHaveBeenCalledWith('instagram:preview:v1:global-slot', slot, { nx: true, px: 10_000 });

    await guardrails.setCache('shortcode-1', { reason: 'gone' }, INSTAGRAM_PREVIEW_CACHE_TTLS.gone);
    expect(redis.set).toHaveBeenCalledWith(
      'instagram:preview:v1:shortcode-1',
      { reason: 'gone' },
      { ex: 86_400 },
    );
    await expect(guardrails.getCache('shortcode-1')).resolves.toEqual({ reason: 'gone' });
  });

  it('opens and clears the Instagram-specific block breaker', async () => {
    const { redis, values } = redisStub(() => 1_000_000);
    const guardrails = createInstagramPreviewGuardrails(redis, () => 1_000_000);
    await expect(guardrails.openBreaker()).resolves.toBe(15 * 60_000);
    expect(await guardrails.isBreakerOpen()).toBe(true);
    expect(values.has('instagram:preview:v1:breaker:until')).toBe(true);
    await guardrails.clearBreaker();
    expect(await guardrails.isBreakerOpen()).toBe(false);
  });

  it('counts distinct login-walled posts in a window and resets on clear', async () => {
    let clock = 1_000_000;
    const { redis } = redisStub(() => clock);
    const guardrails = createInstagramPreviewGuardrails(redis, () => clock);
    await expect(guardrails.recordLoginWall('post-a')).resolves.toBe(1);
    await expect(guardrails.recordLoginWall('post-a')).resolves.toBe(1);
    await expect(guardrails.recordLoginWall('post-b')).resolves.toBe(2);
    await guardrails.clearBreaker();
    await expect(guardrails.recordLoginWall('post-c')).resolves.toBe(1);
    clock += 15 * 60 * 1_000;
    await expect(guardrails.recordLoginWall('post-d')).resolves.toBe(1);
  });
});
