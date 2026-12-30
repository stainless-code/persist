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
 * Names that have nothing under their old key any more. A name that has its new key is one
 * of them, as `move` empties the old one first. From then on, the old key belongs to the
 * name that looks like it: `auth_token` for `auth:token`.
 */
const moved = new Set<string>();

/** The latest call of each name that has an old key. The next one waits for it. */
const lines = new Map<string, Promise<unknown>>();

/** Moving takes several steps, and no other call for this name may come between them. */
const inLine = <T>(name: string, run: () => Promise<T>): Promise<T> => {
  const call = (lines.get(name) ?? Promise.resolve()).then(run);
  const mine = call
    .catch(() => {})
    .then(() => {
      if (lines.get(name) === mine) lines.delete(name);
    });
  lines.set(name, mine);
  return call;
};

/**
 * Saves, and with the first save the entry leaves its old key. That key is emptied before
 * the new one is written. The other way round, an app that is closed in between would have
 * both, and the old entry would be back after a logout.
 */
const move = async (name: string, old: string, value: string) => {
  const key = keyOf(name);
  const unreadable = () => undefined;
  if (!moved.has(name)) {
    const current = await SecureStore.getItemAsync(key).catch(unreadable);
    if (typeof current === "string") moved.add(name);
  }
  if (moved.has(name)) return SecureStore.setItemAsync(key, value);

  const text = await SecureStore.getItemAsync(old).catch(unreadable);
  try {
    if (text !== null) await SecureStore.deleteItemAsync(old);
    await SecureStore.setItemAsync(key, value);
  } catch (error) {
    // The last good entry goes back to where it was.
    if (typeof text === "string") {
      await SecureStore.deleteItemAsync(key).catch(() => {});
      await SecureStore.setItemAsync(old, text).catch(() => {});
    }
    throw error;
  }
  moved.add(name);
};

/**
 * `StateStorage` over `expo-secure-store` — fully async, string-wire, backed
 * by the platform keychain/keystore. Values are encrypted at rest by the OS.
 *
 * **~2KB value limit per key** (platform-imposed) — use this for small secrets
 * (auth tokens, short prefs), not large state. Oversized writes reject; pair
 * `partialize` to persist only a small slice.
 *
 * SecureStore keys must match `/^[\w.-]+$/`. A Persist name that does is its own key,
 * unless it looks like one of the keys that Persist makes. In any other one, each character
 * that isn't allowed becomes its code (`auth:token` is saved under `auth_.3a_token`), so
 * names that differ never have the same key. What 0.8.0 and older saved is still found for
 * names with no other such character than `:`.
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
    getItem: (name) => {
      const old = findsOld(name) && oldKeyOf(name);
      if (!old) return SecureStore.getItemAsync(keyOf(name));
      return inLine(name, async () => {
        const value = await SecureStore.getItemAsync(keyOf(name));
        if (value !== null) moved.add(name);
        return moved.has(name) ? value : SecureStore.getItemAsync(old);
      });
    },
    setItem: (name, value) => {
      const old = findsOld(name) && oldKeyOf(name);
      if (!old) return SecureStore.setItemAsync(keyOf(name), value);
      return inLine(name, () => move(name, old, value));
    },
    removeItem: (name) => {
      const old = oldKeyOf(name);
      if (!old) return SecureStore.deleteItemAsync(keyOf(name));
      return inLine(name, async () => {
        await Promise.all([
          !moved.has(name) && SecureStore.deleteItemAsync(old),
          SecureStore.deleteItemAsync(keyOf(name)),
        ]);
        moved.add(name);
      });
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
