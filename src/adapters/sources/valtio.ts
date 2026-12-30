// valtio source adapter — peer `valtio` >=1.0.0.
import { getVersion, snapshot, subscribe } from "valtio/vanilla";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

type Parts = Record<PropertyKey, unknown>;

const isObject = (value: unknown): value is Parts =>
  typeof value === "object" && value !== null;

const enumerableKeys = (value: object): PropertyKey[] =>
  Reflect.ownKeys(value).filter((key) =>
    Object.prototype.propertyIsEnumerable.call(value, key),
  );

/**
 * A snapshot is read-only, so none of its parts may go into the proxy. Each part of
 * `before` belongs to a live one: put that back, and whoever holds it keeps it.
 */
const withLiveParts = (before: object, live: object) => {
  const origins = new Map<unknown, unknown>();
  const pair = (part: unknown, origin: unknown) => {
    if (!isObject(part) || !isObject(origin) || origins.has(part)) return;
    origins.set(part, origin);
    // The same object on both sides is a `ref`: valtio leaves it alone, and so do we.
    if (part === origin) return;
    for (const key of enumerableKeys(part)) pair(part[key], origin[key]);
  };
  pair(before, live);

  const done = new Map<unknown, unknown>();
  const revive = (value: unknown): unknown => {
    if (!isObject(value)) return value;
    if (origins.has(value)) return origins.get(value);
    if (done.has(value)) return done.get(value);
    done.set(value, value);
    const isList = Array.isArray(value);
    if (!isList && Object.getPrototypeOf(value) !== Object.prototype) {
      return value;
    }
    let copy: Parts | undefined;
    for (const key of enumerableKeys(value)) {
      const part = revive(value[key]);
      if (part === value[key]) continue;
      copy ??= (isList ? [...(value as unknown[])] : { ...value }) as Parts;
      copy[key] = part;
    }
    if (copy) done.set(value, copy);
    return copy ?? value;
  };
  return revive;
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
      store: proxyObject,
      getState: () => snapshot(proxyObject) as TState,
      setState: (updater) => {
        const before = snapshot(proxyObject) as TState;
        const next = updater(before);
        const revive = withLiveParts(before, proxyObject);
        const live = proxyObject as Parts;
        if (Array.isArray(next) && Array.isArray(live))
          live.length = next.length;
        for (const key of enumerableKeys(next)) {
          const value = (next as Parts)[key];
          if (!Object.is(value, (before as Parts)[key])) {
            live[key] = revive(value);
          }
        }
      },
      subscribe: (listener) => {
        // Valtio tells it a moment later. The version goes up at once with each change.
        const version = () => getVersion(proxyObject) ?? 0;
        let told = version();
        const tell = () => {
          if (version() <= told) return;
          told = version();
          listener();
        };
        const stop = subscribe(proxyObject, tell);
        return {
          tellNow: tell,
          unsubscribe: () => {
            stop();
            // Valtio 1.0 still calls after that.
            told = Infinity;
          },
        };
      },
    },
    options,
  );
}
