/** What the app has, beside what it would have after a reload. */

export type Path = readonly string[];

export interface Row {
  path: Path;
  key: string;
  /** The heading of the rows below it. */
  isGroup?: boolean;
  app?: unknown;
  back?: unknown;
  /** After a reload, this value isn't the same. */
  isOff?: boolean;
  /** It is in the storage as `partialize` gave it, so the app or the codec changes it. */
  isWritten?: boolean;
  /** It comes back, but as something else, such as a date as text. */
  isOtherKind?: boolean;
  /** A file looks the same by its size and type. That isn't enough if a write failed. */
  isGuess?: boolean;
  /** `partialize` leaves it out, so nobody expects it back. */
  isLeftOut?: boolean;
}

type Bag = Record<string, unknown>;

/** A plain object or a list: something with values of its own to show. */
export const isBag = (value: unknown): value is Bag => {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
};

/** A function in a store is an action. No storage keeps it, and nobody expects it to. */
export const isAction = (value: unknown): boolean =>
  typeof value === "function" || typeof value === "symbol";

const isBlob = (value: unknown): value is Blob =>
  typeof Blob !== "undefined" && value instanceof Blob;

/** Two lists of one length, or two objects. */
const isSameContainer = (a: Bag, b: Bag): boolean =>
  Array.isArray(a) === Array.isArray(b) &&
  (!Array.isArray(a) || a.length === (b as unknown as unknown[]).length);

const isSameBytes = (a: Uint8Array, b: Uint8Array): boolean =>
  a.length === b.length && a.every((byte, index) => byte === b[index]);

/** Pairs that are being compared already count as the same: a value can contain itself. */
export const isSame = (
  a: unknown,
  b: unknown,
  pairs = new Map<object, Set<object>>(),
): boolean => {
  if (a === b || Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  const partners = pairs.get(a) ?? new Set();
  if (partners.has(b)) return true;
  pairs.set(a, partners.add(b));
  const deeper = (x: unknown, y: unknown) => isSame(x, y, pairs);
  if (isBag(a) && isBag(b)) {
    if (!isSameContainer(a, b)) return false;
    const keys = new Set([...Object.keys(a), ...Object.keys(b)]);
    return [...keys].every((key) => deeper(a[key], b[key]));
  }
  if (Object.getPrototypeOf(a) !== Object.getPrototypeOf(b)) return false;
  if (a instanceof Date) return Object.is(+a, +(b as Date));
  if (a instanceof Map || a instanceof Set) {
    const other = b as typeof a;
    return a.size === other.size && deeper([...a], [...other]);
  }
  if (a instanceof RegExp || a instanceof URL) return String(a) === String(b);
  if (ArrayBuffer.isView(a)) {
    const bytes = (view: ArrayBufferView) =>
      new Uint8Array(view.buffer, view.byteOffset, view.byteLength);
    return isSameBytes(bytes(a), bytes(b as ArrayBufferView));
  }
  if (a instanceof ArrayBuffer) {
    return isSameBytes(new Uint8Array(a), new Uint8Array(b as ArrayBuffer));
  }
  if (a instanceof Error) return String(a) === String(b);
  // Its content can only be read later. See `isGuess` for what that means.
  if (isBlob(a))
    return a.size === (b as Blob).size && a.type === (b as Blob).type;
  // Nothing to see from outside, so nobody can say that it is the same.
  return Object.keys(a).length > 0 && deeper({ ...a }, { ...b });
};

const nameOf = (value: object): string =>
  (value.constructor as { name?: string } | undefined)?.name ?? "object";

export const kindOf = (value: unknown): string => {
  if (value === null || value === undefined) return "nothing";
  if (Array.isArray(value)) return "a list";
  if (isBag(value)) return "an object";
  if (value instanceof Date) return "a date";
  if (typeof value === "object") {
    const name = nameOf(value);
    return `${/^[AEIOU]/u.test(name) ? "an" : "a"} ${name}`;
  }
  return typeof value === "string"
    ? "text"
    : typeof value === "boolean"
      ? "true or false"
      : "a number";
};

const LONGEST = 300;

export const show = (value: unknown): string => {
  if (typeof value === "string") {
    return JSON.stringify(
      value.length > LONGEST ? `${value.slice(0, LONGEST)}…` : value,
    );
  }
  if (value instanceof Date) {
    return Number.isNaN(+value) ? "Invalid Date" : value.toISOString();
  }
  if (value instanceof Map || value instanceof Set) {
    return `${value.constructor.name}(${value.size})`;
  }
  if (isBag(value)) {
    const inside = Object.keys(value).length > 0 ? "…" : "";
    return Array.isArray(value) ? `[${inside}]` : `{${inside}}`;
  }
  if (typeof value === "object" && value !== null) return nameOf(value);
  return typeof value === "bigint" ? `${value}n` : String(value);
};

export interface Sides {
  /** The state of the app. */
  app: unknown;
  /** What the app would have after a reload. */
  after: unknown;
  /** The part that is saved: what `partialize` returns. */
  slice: unknown;
  /** What the storage has. */
  saved: unknown;
}

/** A part that is reached in many ways is shown once for each, and that can explode. */
const MOST_ROWS = 100_000;

/** Every value, one below the other. */
export const compare = (sides: Sides): Row[] => {
  const rows: Row[] = [];
  const parents = new Set<unknown>();

  const walk = (path: Path, here: Sides, isLeftOut: boolean) => {
    const { after, app, saved, slice } = here;
    const value = app === undefined ? after : app;
    const key = path.at(-1) ?? "value";
    // An empty list is a value: it can be missing in the storage like any other.
    const canOpen =
      isBag(value) &&
      rows.length < MOST_ROWS &&
      Object.keys(value).length > 0 &&
      !parents.has(value) &&
      (isLeftOut ||
        after === undefined ||
        (isBag(after) && Array.isArray(after) === Array.isArray(value)));
    if (!canOpen) {
      if (isAction(value)) return;
      const isOff = !isLeftOut && !isSame(app, after);
      rows.push({
        path,
        key,
        app,
        back: after,
        isOff,
        isOtherKind:
          isOff &&
          app !== undefined &&
          after !== undefined &&
          kindOf(app) !== kindOf(after),
        isWritten: isSame(slice, saved),
        isGuess: !isOff && isBlob(app),
        isLeftOut,
      });
      return;
    }
    if (path.length > 0) {
      rows.push({ path, key, isGroup: true, app: value, isLeftOut });
    }
    parents.add(value);
    const inside = (side: unknown) => (isBag(side) ? side : {});
    const [a, b] = [inside(app), inside(after)];
    const [c, d] = [inside(slice), inside(saved)];
    // A shorter list is a change. A missing field is one that `partialize` leaves out.
    const canLeaveOut = isBag(slice) && !Array.isArray(slice);
    for (const part of new Set([...Object.keys(a), ...Object.keys(b)])) {
      walk(
        [...path, part],
        { app: a[part], after: b[part], slice: c[part], saved: d[part] },
        isLeftOut || (canLeaveOut && part in a && !(part in c) && !(part in d)),
      );
    }
    parents.delete(value);
  };

  walk([], sides, false);
  return rows;
};

/** The state of the list items on the way to a value: is it still the same one? */
export const itemsOn = (state: unknown, path: Path): unknown[] => {
  const items: unknown[] = [];
  let here = state;
  for (const key of path) {
    if (!isBag(here)) return items;
    const next = here[key];
    if (Array.isArray(here)) items.push(next);
    here = next;
  }
  return items;
};

/** For values of the app that the panel hands to a function of the app. */
export const copyOf = <T>(value: T, seen = new Map<unknown, unknown>()): T => {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value) as T;
  const keep = <C>(copy: C): C => {
    seen.set(value, copy);
    return copy;
  };
  if (value instanceof Date) return keep(new Date(value)) as T;
  if (value instanceof Map) {
    const copy = keep(new Map());
    for (const [key, inner] of value) {
      copy.set(copyOf(key, seen), copyOf(inner, seen));
    }
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = keep(new Set());
    for (const inner of value) copy.add(copyOf(inner, seen));
    return copy as T;
  }
  if (!isBag(value)) return value;
  const copy = keep(
    (Array.isArray(value) ? new Array(value.length) : {}) as Bag,
  );
  for (const [key, inner] of Object.entries(value)) {
    copy[key] = copyOf(inner, seen);
  }
  return copy as T;
};

/** The state with one value changed. Everything around it is copied, not changed. */
export const put = (state: unknown, path: Path, value: unknown): unknown => {
  const [key, ...rest] = path;
  if (key === undefined) return value;
  const copy = (
    Array.isArray(state) ? [...state] : { ...(state as Bag) }
  ) as Bag;
  copy[key] = put(copy[key], rest, value);
  return copy;
};
