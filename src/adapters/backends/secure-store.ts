// expo-secure-store backend — peer `expo-secure-store` >=12.0.0. ~2KB/key limit — for small secrets.
import * as SecureStore from "expo-secure-store";

import type { PersistStorage, StateStorage } from "../../core/persist-core";
import { createJSONStorage } from "../../core/persist-core";

/** What a key has that `keyOf` has made. */
const CODE = /_\.[\da-f]+_/;

/**
 * A name that Secure Store takes is its own key. In any other one, each sign that isn't
 * allowed becomes its code: `auth:token` is `auth_.3a_token`. There, a `_` becomes one
 * too, so that it always begins or ends a code. A name that looks like such a key is
 * written in this way as well, so two names never have the same key.
 */
const keyOf = (name: string): string =>
  /^[\w.-]*$/.test(name) && !CODE.test(name)
    ? name
    : name.replace(
        /[^a-zA-Z\d.-]/g,
        (sign) => `_.${sign.charCodeAt(0).toString(16)}_`,
      );

/**
 * Up to 0.8.0, each sign that isn't allowed became `_`, so several names could share this
 * key. `undefined` if it is the key of today, or one that `keyOf` makes for another name.
 */
const oldKeyOf = (name: string): string | undefined => {
  const old = name.replace(/[^\w.-]/g, "_");
  return old === name || CODE.test(old) ? undefined : old;
};

/**
 * With `:` as the only sign that isn't allowed, it is a name that a developer writes, and
 * it gets its old entry. Any other sign may come from the name of a user, and then nobody
 * can say whose the old entry is.
 */
const findsOld = (name: string): boolean => /^[\w.:-]+$/.test(name);

/**
 * `StateStorage` over `expo-secure-store` — fully async, string-wire, backed
 * by the platform keychain/keystore. Values are encrypted at rest by the OS.
 *
 * **~2KB value limit per key** (platform-imposed) — use this for small secrets
 * (auth tokens, short prefs), not large state. Oversized writes reject; pair
 * `partialize` to persist only a small slice.
 *
 * SecureStore keys must match `/^[\w.-]+$/`. A Persist name that does is its own key. In
 * any other one, each character that isn't allowed becomes its code (`auth:token` is saved
 * under `auth_.3a_token`), so names that differ never have the same key. What 0.8.0 and
 * older saved is still found for names with no other such character than `:`.
 *
 * @example
 * ```ts
 * import { secureStoreStateStorage } from "@stainless-code/persist/backends/secure-store";
 *
 * const storage = secureStoreStateStorage();
 * ```
 */
export function secureStoreStateStorage(): StateStorage {
  // Names that have nothing under their old key any more. From then on, that key belongs to
  // the name that looks like it: `auth_token` for `auth:token`.
  const moved = new Set<string>();

  return {
    getItem: async (name) => {
      const value = await SecureStore.getItemAsync(keyOf(name));
      const old = oldKeyOf(name);
      if (!old || !findsOld(name) || moved.has(name)) return value;
      if (value === null) return SecureStore.getItemAsync(old);
      moved.add(name);
      return value;
    },
    setItem: async (name, value) => {
      await SecureStore.setItemAsync(keyOf(name), value);
      const old = oldKeyOf(name);
      if (!old || !findsOld(name) || moved.has(name)) return;
      // The state is saved, whatever happens to the old one. The next write tries again.
      await SecureStore.deleteItemAsync(old).then(
        () => moved.add(name),
        () => {},
      );
    },
    removeItem: async (name) => {
      const old = moved.has(name) ? undefined : oldKeyOf(name);
      // At once, as the app may be closed right after it.
      await Promise.all([
        old && SecureStore.deleteItemAsync(old),
        SecureStore.deleteItemAsync(keyOf(name)),
      ]);
      moved.add(name);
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
