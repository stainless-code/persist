// valtio source adapter — peer `valtio` >=1.0.0.
import { snapshot, subscribe } from "valtio/vanilla";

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

const isIterable = (value: object): value is Iterable<unknown> =>
  Symbol.iterator in value && !Array.isArray(value);

/** What Valtio leaves alone and the app may change in place. The core has a copy. */
const isPlainHolder = (value: unknown): boolean =>
  value instanceof Map || value instanceof Set || value instanceof Date;

/**
 * Remembers which part of the proxy each part of the start was. Returns a function that
 * puts these parts back with what they held. So `const { cart } = state` goes on working,
 * and so do a class, a `ref`, a `proxyMap`, and a value that is worked out from others.
 */
const rememberParts = (start: object, proxyObject: object) => {
  const origins = new Map<unknown, object>();
  const pair = (part: unknown, origin: unknown) => {
    // The same object on both sides is one that Valtio doesn't look into.
    if (!isObject(part) || !isObject(origin) || part === origin) return;
    if (origins.has(part)) return;
    origins.set(part, origin);
    if (isIterable(part) && isIterable(origin)) {
      const items = [...origin];
      [...part].forEach((item, index) => pair(item, items[index]));
    } else for (const key of enumerableKeys(part)) pair(part[key], origin[key]);
  };
  pair(start, proxyObject);

  return (copy: unknown): void => {
    const done = new Set<unknown>();
    const restore = (part: unknown, copied: unknown): unknown => {
      const origin = origins.get(part) as Parts | undefined;
      if (!origin) return isPlainHolder(part) ? copied : part;
      if (done.has(part)) return origin;
      done.add(part);
      const then = part as Parts;
      if (isIterable(origin)) {
        // `proxyMap` and `proxySet` keep what they hold to themselves. The list of an entry
        // is a new one each time, and only its parts are known.
        const [map, set] = [origin, origin] as unknown as [
          Map<unknown, unknown>,
          Set<unknown>,
        ];
        const items = [...(part as Iterable<unknown>)];
        map.clear();
        for (const item of items) {
          if (!("set" in map)) set.add(restore(item, item));
          else {
            const [key, value] = item as [unknown, unknown];
            map.set(restore(key, key), restore(value, value));
          }
        }
        return origin;
      }
      if (Array.isArray(origin)) origin.length = (part as unknown[]).length;
      for (const key of enumerableKeys(origin)) {
        if (!(key in then)) delete origin[key];
      }
      for (const key of enumerableKeys(then)) {
        const value = restore(
          then[key],
          isObject(copied) ? copied[key] : undefined,
        );
        if (!Object.is(origin[key], value)) origin[key] = value;
      }
      return origin;
    };
    restore(start, copy);
  };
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
  const restoreParts = rememberParts(
    snapshot(proxyObject) as object,
    proxyObject,
  );
  /** Valtio tells a change a moment later. This is the state it told of last. */
  let told: unknown = snapshot(proxyObject);
  /** The state after a change by Persist, which nobody has to save. */
  let own: unknown;
  return persistSource(
    {
      getState: () => snapshot(proxyObject) as TState,
      setState: (updater) => {
        const before = snapshot(proxyObject) as TState;
        // A change by the user that is still to be told. It must not get lost in this one.
        const hasNews = before !== told;
        const next = updater(before);
        const revive = withLiveParts(before, proxyObject);
        const live = proxyObject as Parts;
        for (const key of enumerableKeys(next)) {
          const value = (next as Parts)[key];
          if (!Object.is(value, (before as Parts)[key])) {
            live[key] = revive(value);
          }
        }
        if (!hasNews) told = own = snapshot(proxyObject);
      },
      replaceState: (state) => {
        restoreParts(state);
        told = own = snapshot(proxyObject);
      },
      subscribe: (listener) => {
        const unsub = subscribe(proxyObject, () => {
          told = snapshot(proxyObject);
          if (told !== own) listener();
        });
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
