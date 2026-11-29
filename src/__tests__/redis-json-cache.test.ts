/** @jest-environment node */
jest.mock('server-only', () => ({}));

import { getOrLoadWithRedis, type JsonCacheRedis } from '@/lib/redis-json-cache';

describe('shared JSON cache', () => {
  it('reuses a cached lookup across callers and falls back to the guarded loader on cache errors', async () => {
    const values = new Map<string, unknown>();
    const redis: JsonCacheRedis = {
      get: async <T>(key: string) => (values.get(key) as T | undefined) ?? null,
      set: async (key, value, options) => {
        expect(options.ex).toBe(3600);
        values.set(key, value);
      },
    };
    const load = jest.fn().mockResolvedValue({ placeId: 'ChIJ1' });

    await expect(getOrLoadWithRedis(redis, 'place-query:hash', 3600, load)).resolves.toEqual({ placeId: 'ChIJ1' });
    await expect(getOrLoadWithRedis(redis, 'place-query:hash', 3600, load)).resolves.toEqual({ placeId: 'ChIJ1' });
    expect(load).toHaveBeenCalledTimes(1);

    const brokenRedis: JsonCacheRedis = {
      get: async () => { throw new Error('cache down'); },
      set: async () => { throw new Error('cache down'); },
    };
    await expect(getOrLoadWithRedis(brokenRedis, 'another', 3600, async () => 'loaded')).resolves.toBe('loaded');
  });
});
