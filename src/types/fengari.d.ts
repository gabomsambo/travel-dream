declare module 'fengari' {
  export type LuaState = unknown;

  export const lua: {
    lua_newtable(L: LuaState): void;
    lua_pushcfunction(L: LuaState, fn: (L: LuaState) => number): void;
    lua_tojsstring(L: LuaState, index: number): string;
    lua_pushnil(L: LuaState): void;
    lua_pushstring(L: LuaState, value: Uint8Array): void;
    lua_pushinteger(L: LuaState, value: number): void;
    lua_setfield(L: LuaState, index: number, key: Uint8Array): void;
    lua_setglobal(L: LuaState, name: Uint8Array): void;
    lua_rawseti(L: LuaState, index: number, n: number): void;
    lua_rawgeti(L: LuaState, index: number, n: number): void;
    lua_tointeger(L: LuaState, index: number): number;
    lua_pop(L: LuaState, n: number): void;
    lua_pcall(L: LuaState, nargs: number, nresults: number, errfunc: number): number;
  };

  export const lauxlib: {
    luaL_newstate(): LuaState;
    luaL_loadstring(L: LuaState, source: Uint8Array): number;
  };

  export const lualib: {
    luaL_openlibs(L: LuaState): void;
  };

  export function to_luastring(value: string): Uint8Array;
}
