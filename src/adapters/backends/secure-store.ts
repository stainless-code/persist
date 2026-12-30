// expo-secure-store backend — peer `expo-secure-store` >=12.0.0. ~2KB/key limit — for small secrets.
import * as SecureStore from "expo-secure-store";

import type { PersistStorage, StateStorage } from "../../core/persist-core";
import { createJSONStorage } from "../../core/persist-core";

/**
 * Each sign that Secure Store doesn't take becomes its code: `auth:token` is
 * `auth_.3a_token`. A `_` becomes one too, so that it always begins or ends a code, and
 * two names never have the same key.
 */
const keyOf = (name: string): string =>
  name.replace(
    /[^a-zA-Z\d.-]/g,
    (sign) => `_.${sign.charCodeAt(0).toString(16)}_`,
  );

/**
 * Up to 0.8.0, each such sign became `_`, so several names could share this key.
 * `undefined` if it is the key of today, for this name or for another one.
 */
const oldKeyOf = (name: string): string | undefined => {
  const old = name.replace(/[^\w.-]/g, "_");
  return old === keyOf(name) || /_\.[\da-f]+_/.test(old) ? undefined : old;
};

/**
 * Only with `:` between the parts, an old entry goes to the name that asks for it. A `_`
 * or another sign may come from the name of a user, and then nobody can say whose it is.
 */
const isPlain = (name: string): boolean => /^[a-zA-Z\d.:-]+$/.test(name);

/**
 * `StateStorage` over `expo-secure-store` — fully async, string-wire, backed
 * by the platform keychain/keystore. Values are encrypted at rest by the OS.
 *
 * **~2KB value limit per key** (platform-imposed) — use this for small secrets
 * (auth tokens, short prefs), not large state. Oversized writes reject; pair
 * `partialize` to persist only a small slice.
 *
 * SecureStore keys must match `/^[\w.-]+$/`. Letters, digits, `.` and `-` of a Persist
 * name stay, and each other character becomes its code (`auth:token` is saved under
 * `auth_.3a_token`), so names that differ never share an entry. What 0.8.0 and older
 * saved is still found for names with only `:` between the parts.
 *
 * @example
 * ```ts
 * import { secureStoreStateStorage } from "@stainless-code/persist/backends/secure-store";
 *
 * const storage = secureStoreStateStorage();
 * ```
 */
export function secureStoreStateStorage(): StateStorage {
  return {
    getItem: async (name) => {
      const value = await SecureStore.getItemAsync(keyOf(name));
      const old = oldKeyOf(name);
      if (value !== null || !old || !isPlain(name)) return value;
      return SecureStore.getItemAsync(old);
    },
    setItem: async (name, value) => {
      await SecureStore.setItemAsync(keyOf(name), value);
      const old = oldKeyOf(name);
      // The state is saved, whatever happens to the old one. The next write tries again.
      if (old && isPlain(name))
        await SecureStore.deleteItemAsync(old).catch(() => {});
    },
    removeItem: async (name) => {
      const old = oldKeyOf(name);
      // At once, as the app may be closed right after it.
      await Promise.all([
        old && SecureStore.deleteItemAsync(old),
        SecureStore.deleteItemAsync(keyOf(name)),
      ]);
    },
  };
}

/**
 * Build a JSON-encoded `PersistStorage` over `expo-secure-store`. Async backend
 * → `useHydrated` gating is mandatory. **~2KB value limit per key** — keep
 * persisted state small; use `partialize` to project a tiny slice (e.g. an auth
 * token) and a different backend (IndexedDB, MMKV) for larger state.
 *
 * @example
 * ```ts
 * import { createSecureStoreStorage } from "@stainless-code/persist/backends/secure-store";
 * import { persistStore } from "@stainless-code/persist/sources/tanstack-store";
 *
 * const storage = createSecureStoreStorage<Pick<Auth, "token">>()!;
 * persistStore(store, {
 *   name: "auth:token:v1",
 *   storage,
 *   partialize: ({ token }) => ({ token }),
 * });
 * ```
 */
export function createSecureStoreStorage<S>(): PersistStorage<S> | undefined {
  return createJSONStorage<S>(() => secureStoreStateStorage());
}
