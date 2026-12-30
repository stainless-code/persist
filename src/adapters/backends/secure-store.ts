// expo-secure-store backend — peer `expo-secure-store` >=12.0.0. ~2KB/key limit — for small secrets.
import * as SecureStore from "expo-secure-store";

import type { PersistStorage, StateStorage } from "../../core/persist-core";
import { createJSONStorage } from "../../core/persist-core";

/** What only a key has that is made of codes. */
const CODE = /_\.[\da-f]+_/;

/** The key that every name had up to 0.8.0, so several names could share one. */
const oldKeyOf = (name: string): string => name.replace(/[^\w.-]/g, "_");

/**
 * A name of allowed signs and `:` keeps the key it always had: `auth:token` is
 * `auth_token`. Another sign may come from the name of a user, and then nobody else may
 * get the entry. So there, each sign other than letters, digits, `.` and `-` becomes its
 * code: `auth_jo+x` is `auth_.5f_jo_.2b_x`. A `_` always begins or ends a code, so two such
 * names never have the same key. A name of the first kind whose key looks like that is
 * written in this way as well.
 */
const keyOf = (name: string): string =>
  /^[\w.:-]*$/.test(name) && !CODE.test(oldKeyOf(name))
    ? oldKeyOf(name)
    : name.replace(
        /[^a-zA-Z\d.-]/g,
        (sign) => `_.${sign.charCodeAt(0).toString(16)}_`,
      );

/**
 * `StateStorage` over `expo-secure-store` — fully async, string-wire, backed
 * by the platform keychain/keystore. Values are encrypted at rest by the OS.
 *
 * **~2KB value limit per key** (platform-imposed) — use this for small secrets
 * (auth tokens, short prefs), not large state. Oversized writes reject; pair
 * `partialize` to persist only a small slice.
 *
 * SecureStore keys must match `/^[\w.-]+$/`. In a Persist name, `:` counts as `_`, so
 * don't use two names that differ only in that. With any other character, such as `@` or
 * `é`, a name has a key of its own (`auth:jo@x` is saved under `auth_.3a_jo_.40_x`), so
 * names with such characters never share an entry.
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
    getItem: (name) => SecureStore.getItemAsync(keyOf(name)),
    setItem: (name, value) => SecureStore.setItemAsync(keyOf(name), value),
    removeItem: async (name) => {
      const key = keyOf(name);
      const old = oldKeyOf(name);
      await Promise.all([
        SecureStore.deleteItemAsync(key),
        // Nothing of 0.8.0 or older stays after a logout. A key with codes is of today.
        old !== key && !CODE.test(old) && SecureStore.deleteItemAsync(old),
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
