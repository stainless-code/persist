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

/** A snapshot can't be written to, and a `ref` is the object of the app itself. */
const isOfSnapshot = (value: unknown): value is Parts => {
  if (!isObject(value)) return false;
  const keys = Reflect.ownKeys(value);
  // A file or a date has no keys, but it isn't empty.
  if (keys.length === 0)
    return Object.getPrototypeOf(value) === Object.prototype;
  return keys.every(
    (key) =>
      (key === "length" && Array.isArray(value)) ||
      Object.getOwnPropertyDescriptor(value, key)!.writable === false,
  );
};

const isSameKind = (a: object, b: object): boolean =>
  Array.isArray(a) === Array.isArray(b) &&
  Object.getPrototypeOf(a) === Object.getPrototypeOf(b);

/** A part of a snapshot, as something that can be changed. */
const thaw = (value: unknown, done = new Map<unknown, Parts>()): unknown => {
  if (!isOfSnapshot(value)) return value;
  const known = done.get(value);
  if (known) return known;
  const copy = (
    Array.isArray(value) ? [] : Object.create(Object.getPrototypeOf(value))
  ) as Parts;
  done.set(value, copy);
  for (const key of enumerableKeys(value)) copy[key] = thaw(value[key], done);
  return copy;
};

/**
 * Writes a snapshot back into the parts that are there, so that `const { cart } = state`
 * goes on working, and so do a class and a value that is worked out from others.
 */
const restore = (
  live: object,
  start: object,
  done = new Set<unknown>(),
): void => {
  if (done.has(start)) return;
  done.add(start);
  // `proxyMap` and `proxySet` keep what they hold to themselves.
  if (Symbol.iterator in live && !Array.isArray(live)) {
    const [to, from] = [live, start] as [Map<unknown, unknown>, object];
    to.clear();
    if ("set" in to) {
      for (const [key, value] of from as typeof to) to.set(key, thaw(value));
    } else {
      const items = to as unknown as Set<unknown>;
      for (const item of from as typeof items) items.add(thaw(item));
    }
    return;
  }
  if (Array.isArray(live)) live.length = (start as unknown[]).length;
  const [to, from] = [live as Parts, start as Parts];
  for (const key of enumerableKeys(to)) if (!(key in from)) delete to[key];
  for (const key of enumerableKeys(from)) {
    const [now, then] = [to[key], from[key]];
    if (Object.is(now, then)) continue;
    if (isObject(now) && isOfSnapshot(then) && isSameKind(now, then)) {
      restore(now, then, done);
    } else to[key] = thaw(then);
  }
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
  // Nothing changes it, and it knows more than a copy: what is a class, and what a `ref`.
  const start = snapshot(proxyObject);
  let restored: unknown;
  return persistSource(
    {
      getState: () => snapshot(proxyObject) as TState,
      setState: (updater) => {
        const before = snapshot(proxyObject) as TState;
        const next = updater(before);
        const revive = withLiveParts(before, proxyObject);
        const live = proxyObject as Parts;
        for (const key of enumerableKeys(next)) {
          const value = (next as Parts)[key];
          if (!Object.is(value, (before as Parts)[key])) {
            live[key] = revive(value);
          }
        }
      },
      replaceState: () => {
        restore(proxyObject, start as object);
        restored = snapshot(proxyObject);
      },
      subscribe: (listener) => {
        const unsub = subscribe(proxyObject, () => {
          // Valtio tells it a moment later, when it looks like a change of the user.
          if (snapshot(proxyObject) !== restored) listener();
        });
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
