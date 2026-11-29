/** @jest-environment node */
jest.mock('server-only', () => ({}));

import {
  getSpendLimits,
  reserveSpendWithRedis,
  SpendLimitError,
  type SpendRedis,
} from '@/lib/spend-guard';

describe('spend guard', () => {
  const now = new Date('2026-11-29T10:00:00.000Z');

  it('uses documented defaults and accepts positive integer overrides', () => {
    expect(getSpendLimits('gemini-vision')).toEqual({ global: 250, user: 50 });
    expect(getSpendLimits('blob-bytes')).toEqual({ global: 10 * 1024 ** 3, user: 5 * 1024 ** 3 });
    process.env.SPEND_GEMINI_VISION_GLOBAL_DAILY = '333';
    process.env.SPEND_GEMINI_VISION_USER_DAILY = '44';
    expect(getSpendLimits('gemini-vision')).toEqual({ global: 333, user: 44 });
    delete process.env.SPEND_GEMINI_VISION_GLOBAL_DAILY;
    delete process.env.SPEND_GEMINI_VISION_USER_DAILY;
  });

  it('atomically asks Redis to reserve both daily counters and only proceeds when allowed', async () => {
    const evalMock = jest.fn().mockResolvedValue([1, 200, 40, 1, 1]);
    const redis: SpendRedis = { eval: evalMock };
    const warn = jest.spyOn(console, 'warn').mockImplementation(() => undefined);

    await expect(reserveSpendWithRedis(redis, 'gemini-vision', 'user-secret', 2, {
      global: 250,
      user: 50,
    }, now)).resolves.toBeUndefined();

    const [script, keys, args] = evalMock.mock.calls[0] as [string, string[], string[]];
    expect(script).toContain("redis.call('INCRBY'");
    expect(keys[0]).toBe('spend:v1:2026-11-29:gemini-vision:global');
    expect(keys[1]).not.toContain('user-secret');
    expect(args.slice(0, 3)).toEqual(['2', '250', '50']);
    expect(warn).toHaveBeenCalledTimes(2);
    warn.mockRestore();
  });

  it('rejects a Redis-denied reservation and fails closed on Redis errors or malformed replies', async () => {
    await expect(reserveSpendWithRedis(
      { eval: async <T>() => [0, 250, 20, 0, 0] as T }, 'places-photo', 'user-a', 1,
      { global: 250, user: 20 }, now,
    )).rejects.toMatchObject<Partial<SpendLimitError>>({ code: 'limit' });

    await expect(reserveSpendWithRedis(
      { eval: async () => { throw new Error('offline'); } }, 'places-photo', 'user-a', 1,
      { global: 250, user: 20 }, now,
    )).rejects.toMatchObject<Partial<SpendLimitError>>({ code: 'unavailable' });

    await expect(reserveSpendWithRedis(
      { eval: async <T>() => 'unexpected' as T }, 'places-photo', 'user-a', 1,
      { global: 250, user: 20 }, now,
    )).rejects.toMatchObject<Partial<SpendLimitError>>({ code: 'unavailable' });
  });

  it('reserves blob bytes as the requested unit amount', async () => {
    const evalMock = jest.fn().mockResolvedValue([1, 10_485_760, 10_485_760, 0, 0]);
    await reserveSpendWithRedis(
      { eval: evalMock }, 'blob-bytes', 'user-a', 10 * 1024 * 1024,
      { global: 1024 * 1024 * 1024, user: 100 * 1024 * 1024 }, now,
    );
    expect((evalMock.mock.calls[0] as unknown[])[2]).toContain(String(10 * 1024 * 1024));
  });
});
