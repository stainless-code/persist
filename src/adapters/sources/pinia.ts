// pinia source adapter — peers `pinia` >=2.0.0 and its own peer `vue`.
import type { Store, StoreState } from "pinia";
import { effect, effectScope, toRaw, unref } from "vue";

import type {
  PersistApi,
  PersistOptions,
  ReadableSource,
} from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/**
 * Copies plain objects, lists, maps and sets, at any depth, to get rid of Vue's
 * proxies: IndexedDB can't save them, and `[...store.list, item]` puts them into
 * a plain list, too. Everything else stays what it is: JSON may read an object
 * of a class through its proxy, and one with a `toJSON` in its own way.
 */
function withoutProxies<T>(value: T, seen?: Map<unknown, unknown>): T;
function withoutProxies(
  value: unknown,
  seen = new Map<unknown, unknown>(),
): unknown {
  const live = unref(value);
  if (typeof live !== "object" || live === null) return live;
  if ("toJSON" in live) return live;
  const raw = toRaw(live);
  if (seen.has(raw)) return seen.get(raw);
  const copyOf = (inner: unknown) => withoutProxies(inner, seen);
  const start = <T>(copy: T) => {
    seen.set(raw, copy);
    return copy;
  };
  switch (Object.getPrototypeOf(raw)) {
    case Array.prototype: {
      const copy = start<unknown[]>([]);
      for (const item of live as unknown[]) copy.push(copyOf(item));
      return copy;
    }
    case Map.prototype: {
      const copy = start(new Map<unknown, unknown>());
      for (const [key, item] of live as Map<unknown, unknown>)
        copy.set(copyOf(key), copyOf(item));
      return copy;
    }
    case Set.prototype: {
      const copy = start(new Set<unknown>());
      for (const item of live as Set<unknown>) copy.add(copyOf(item));
      return copy;
    }
    case Object.prototype:
    case null: {
      const copy = start({});
      for (const [key, item] of Object.entries(live)) {
        // Not `copy[key] =`, which would lose a key named `__proto__`.
        Object.defineProperty(copy, key, {
          value: copyOf(item),
          configurable: true,
          enumerable: true,
          writable: true,
        });
      }
      return copy;
    }
    default: {
      return live;
    }
  }
}

/** Vue has no function for this. What an effect of its own reads isn't told to the outer one. */
function untracked<T>(read: () => T): T {
  const scope = effectScope(true);
  try {
    let result!: T;
    scope.run(() => effect(() => void (result = read())));
    return result;
  } finally {
    scope.stop();
  }
}

/**
 * Persist a Pinia store. Hydrate via `$state =` (shallow assign), not object
 * `$patch`. Subscribe with `{ detached: true }` so the listener outlives the
 * effect scope.
 *
 * @example
 * ```ts
 * import { defineStore } from "pinia";
 * import { createJSONStorage } from "@stainless-code/persist";
 * import { persistStore } from "@stainless-code/persist/sources/pinia";
 * const useCountStore = defineStore("count", { state: () => ({ count: 0 }) });
 * const store = useCountStore();
 * const persist = persistStore(store, { name: "count", storage: createJSONStorage(() => localStorage) });
 * ```
 */
export function persistStore<
  TStore extends Store,
  TPersistedState = StoreState<TStore>,
>(
  store: TStore,
  options: PersistOptions<StoreState<TStore>, TPersistedState>,
): PersistApi<StoreState<TStore>, TPersistedState> {
  const source: ReadableSource<StoreState<TStore>> = {
    store,
    getState: () => store.$state as StoreState<TStore>,
    setState: (updater) => {
      store.$state = updater(
        store.$state as StoreState<TStore>,
      ) as TStore["$state"];
    },
    subscribe: (listener) => ({
      unsubscribe: store.$subscribe(() => listener(), { detached: true }),
    }),
    toPlain: withoutProxies,
    readNow: untracked,
  };
  return persistSource(source, options);
}
