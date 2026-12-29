// valtio source adapter — peer `valtio` >=1.0.0.
import { snapshot, subscribe } from "valtio/vanilla";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/** Versions of valtio differ: some freeze a snapshot, some only make its values so. */
const isReadOnly = (value: object): boolean =>
  !Object.isExtensible(value) ||
  Object.values(Object.getOwnPropertyDescriptors(value)).some(
    ({ writable }) => writable === false,
  );

/**
 * A snapshot is read-only, and what goes into the proxy has to be changeable again. What
 * has nothing of a snapshot in it stays the same object, such as one marked with `ref`.
 */
const thaw = <T>(value: T, parents: unknown[] = []): T => {
  if (typeof value !== "object" || value === null) return value;
  const isList = Array.isArray(value);
  if (!isList && Object.getPrototypeOf(value) !== Object.prototype) {
    return value;
  }
  if (parents.includes(value)) return value;
  const inner = Object.entries(value).map(
    ([key, part]) => [key, part, thaw(part, [...parents, value])] as const,
  );
  if (!isReadOnly(value) && inner.every(([, was, is]) => was === is)) {
    return value;
  }
  const copy = (isList ? [] : {}) as Record<string, unknown>;
  for (const [key, , part] of inner) copy[key] = part;
  return copy as T;
};

/**
 * Persist a valtio proxy. `snapshot` for reads, `Object.assign` for writes,
 * `subscribe` for change tracking.
 *
 * @example
 * ```ts
 * import { proxy } from "valtio";
 * import { persistProxy } from "@stainless-code/persist/sources/valtio";
 * const state = proxy({ count: 0 });
 * const persist = persistProxy(state, { name: "count" });
 * ```
 */
export function persistProxy<TState extends object, TPersistedState = TState>(
  proxyObject: TState,
  options: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  return persistSource(
    {
      getState: () => snapshot(proxyObject) as TState,
      setState: (updater) => {
        const before = snapshot(proxyObject) as TState;
        const next = updater(before);
        // Only what is different: the rest keeps its proxies, and who holds them.
        for (const key of Object.keys(next) as (keyof TState)[]) {
          if (next[key] !== before[key]) proxyObject[key] = thaw(next[key]);
        }
      },
      subscribe: (listener) => {
        const unsub = subscribe(proxyObject, () => listener());
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
