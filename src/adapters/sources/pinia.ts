// pinia source adapter — peers `pinia` >=2.0.0 and its own peer `vue`.
import type { Store, StoreState } from "pinia";
import { toRaw, unref } from "vue";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/**
 * A copy without Vue's proxies, which IndexedDB can't save. They can be at any
 * depth: `[...store.list, item]` puts them into a plain list.
 */
function withoutProxies(value: unknown, seen = new Map<unknown, unknown>()) {
  const raw = toRaw(unref(value));
  if (typeof raw !== "object" || raw === null) return raw;
  if (seen.has(raw)) return seen.get(raw);
  const copyOf = (inner: unknown) => withoutProxies(inner, seen);
  const start = <T>(copy: T) => {
    seen.set(raw, copy);
    return copy;
  };
  if (Array.isArray(raw)) {
    const copy = start<unknown[]>([]);
    for (const item of raw) copy.push(copyOf(item));
    return copy;
  }
  if (raw instanceof Map) {
    const copy = start(new Map<unknown, unknown>());
    for (const [key, item] of raw) copy.set(copyOf(key), copyOf(item));
    return copy;
  }
  if (raw instanceof Set) {
    const copy = start(new Set<unknown>());
    for (const item of raw) copy.add(copyOf(item));
    return copy;
  }
  const prototype = Object.getPrototypeOf(raw);
  if (prototype !== Object.prototype && prototype !== null) return raw;
  const copy = start<Record<string, unknown>>({});
  for (const [key, item] of Object.entries(raw)) copy[key] = copyOf(item);
  return copy;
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
  // Loading merges into the live state, so that a field that wasn't saved
  // stays the same object. Only what is saved has to be a copy.
  let isMerging = false;
  return persistSource(
    {
      getState: () =>
        (isMerging
          ? store.$state
          : withoutProxies(store.$state)) as StoreState<TStore>,
      setState: (updater) => {
        isMerging = true;
        try {
          store.$state = updater(
            store.$state as StoreState<TStore>,
          ) as TStore["$state"];
        } finally {
          isMerging = false;
        }
      },
      subscribe: (listener) => ({
        unsubscribe: store.$subscribe(() => listener(), { detached: true }),
      }),
    },
    options,
  );
}
