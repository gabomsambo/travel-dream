/** @jest-environment node */
jest.mock('server-only', () => ({}));

import { lua, lauxlib, lualib, to_luastring } from 'fengari';
import {
  getSpendLimits,
  reserveSpendWithRedis,
  RESERVE_SCRIPT,
  SpendLimitError,
  type SpendRedis,
} from '@/lib/spend-guard';

type LuaState = unknown;
type Counter = { value: number };

/**
 * Runs the real reservation Lua against an in-memory Redis, standing in for the
 * server's GET/INCRBY/EXPIRE contract. Counter state is the oracle: the limits
 * and arithmetic come from the test, not from the script.
 */
function evaluateReservation(
  store: Map<string, Counter>,
  keys: [string, string],
  amount: number,
  globalLimit: number,
  userLimit: number,
): number[] {
  const L: LuaState = lauxlib.luaL_newstate();
  lualib.luaL_openlibs(L);

  lua.lua_newtable(L);
  lua.lua_pushcfunction(L, (state: LuaState): number => {
    const command = lua.lua_tojsstring(state, 1).toUpperCase();
    const key = lua.lua_tojsstring(state, 2);
    if (command === 'GET') {
      const current = store.get(key);
      if (!current) {
        lua.lua_pushnil(state);
      } else {
        lua.lua_pushstring(state, to_luastring(String(current.value)));
      }
      return 1;
    }
    if (command === 'INCRBY') {
      const delta = Number(lua.lua_tojsstring(state, 3));
      const next = (store.get(key)?.value ?? 0) + delta;
      store.set(key, { value: next });
      lua.lua_pushinteger(state, next);
      return 1;
    }
    if (command === 'EXPIRE') {
      lua.lua_pushinteger(state, 1);
      return 1;
    }
    return 0;
  });
  lua.lua_setfield(L, -2, to_luastring('call'));
  lua.lua_setglobal(L, to_luastring('redis'));

  lua.lua_newtable(L);
  keys.forEach((entry, index) => {
    lua.lua_pushstring(L, to_luastring(entry));
    lua.lua_rawseti(L, -2, index + 1);
  });
  lua.lua_setglobal(L, to_luastring('KEYS'));

  lua.lua_newtable(L);
  [amount, globalLimit, userLimit, 3600].forEach((entry, index) => {
    lua.lua_pushstring(L, to_luastring(String(entry)));
    lua.lua_rawseti(L, -2, index + 1);
  });
  lua.lua_setglobal(L, to_luastring('ARGV'));

  if (lauxlib.luaL_loadstring(L, to_luastring(RESERVE_SCRIPT)) !== 0) {
    throw new Error('Could not load the reservation script');
  }
  if (lua.lua_pcall(L, 0, 1, 0) !== 0) {
    throw new Error('The reservation script raised an error');
  }

  const result: number[] = [];
  for (let index = 1; index <= 5; index += 1) {
    lua.lua_rawgeti(L, -1, index);
    result.push(lua.lua_tointeger(L, -1));
    lua.lua_pop(L, 1);
  }
  return result;
}

describe('spend guard', () => {
  const now = new Date('2026-11-29T10:00:00.000Z');
  const globalKey = 'spend:v1:2026-11-29:gemini-vision:global';
  const userKey = 'spend:v1:2026-11-29:gemini-vision:user';

  it('uses documented defaults and accepts positive integer overrides', () => {
    expect(getSpendLimits('gemini-vision')).toEqual({ global: 250, user: 50 });
    expect(getSpendLimits('blob-bytes')).toEqual({ global: 10 * 1024 ** 3, user: 5 * 1024 ** 3 });
    expect(getSpendLimits('blob-uploads')).toEqual({ global: 10_000, user: 500 });
    process.env.SPEND_GEMINI_VISION_GLOBAL_DAILY = '333';
    process.env.SPEND_GEMINI_VISION_USER_DAILY = '44';
    expect(getSpendLimits('gemini-vision')).toEqual({ global: 333, user: 44 });
    delete process.env.SPEND_GEMINI_VISION_GLOBAL_DAILY;
    delete process.env.SPEND_GEMINI_VISION_USER_DAILY;
  });

  it('increments both counters when a reservation is within both ceilings', () => {
    const store = new Map<string, Counter>();
    const result = evaluateReservation(store, [globalKey, userKey], 2, 250, 50);

    expect(result[0]).toBe(1);
    expect(store.get(globalKey)?.value).toBe(2);
    expect(store.get(userKey)?.value).toBe(2);
  });

  it('allows a reservation that lands exactly on the ceiling', () => {
    const store = new Map<string, Counter>([[globalKey, { value: 10 }], [userKey, { value: 10 }]]);
    const result = evaluateReservation(store, [globalKey, userKey], 5, 15, 15);

    expect(result[0]).toBe(1);
    expect(store.get(globalKey)?.value).toBe(15);
    expect(store.get(userKey)?.value).toBe(15);
  });

  it('leaves both counters unchanged when the reservation is over the global ceiling', () => {
    const store = new Map<string, Counter>();
    const result = evaluateReservation(store, [globalKey, userKey], 300, 250, 50);

    expect(result[0]).toBe(0);
    expect(store.has(globalKey)).toBe(false);
    expect(store.has(userKey)).toBe(false);
  });

  it('leaves both counters unchanged when the reservation is over the user ceiling', () => {
    const store = new Map<string, Counter>([[globalKey, { value: 10 }], [userKey, { value: 40 }]]);
    const result = evaluateReservation(store, [globalKey, userKey], 15, 250, 50);

    expect(result[0]).toBe(0);
    expect(store.get(globalKey)?.value).toBe(10);
    expect(store.get(userKey)?.value).toBe(40);
  });

  it('does not increment one counter before rejecting the other', () => {
    const store = new Map<string, Counter>([[globalKey, { value: 240 }], [userKey, { value: 0 }]]);
    const result = evaluateReservation(store, [globalKey, userKey], 20, 250, 50);

    expect(result[0]).toBe(0);
    expect(store.get(globalKey)?.value).toBe(240);
    expect(store.get(userKey)?.value).toBe(0);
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
      { eval: evalMock } as SpendRedis, 'blob-bytes', 'user-a', 10 * 1024 * 1024,
      { global: 1024 * 1024 * 1024, user: 100 * 1024 * 1024 }, now,
    );
    expect((evalMock.mock.calls[0] as unknown[])[2]).toContain(String(10 * 1024 * 1024));
  });

  it('reserves one daily unit for each blob upload token', async () => {
    const evalMock = jest.fn().mockResolvedValue([1, 1, 1, 0, 0]);
    await reserveSpendWithRedis(
      { eval: evalMock } as SpendRedis, 'blob-uploads', 'user-a', 1,
      { global: 10_000, user: 500 }, now,
    );
    expect(evalMock.mock.calls[0][0]).toBe(RESERVE_SCRIPT);
    expect(evalMock.mock.calls[0][2]).toEqual(['1', '10000', '500', expect.any(String)]);
  });
});
