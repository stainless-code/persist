/** What the app has, beside what a reload would bring back. */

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
  /** It comes back, but as something else, such as a date as text. */
  isOtherKind?: boolean;
  /** `partialize` leaves it out, so nobody expects it back. */
  isLeftOut?: boolean;
}

type Bag = Record<string, unknown>;

/** A plain object or a list: something with values of its own to show. */
const isBag = (value: unknown): value is Bag => {
  if (typeof value !== "object" || value === null) return false;
  if (Array.isArray(value)) return true;
  const prototype: unknown = Object.getPrototypeOf(value);
  return prototype === null || prototype === Object.prototype;
};

/** A function in a store is an action. No storage keeps it, and nobody expects it to. */
const isAction = (value: unknown): boolean =>
  typeof value === "function" || typeof value === "symbol";

const DEEP_ENOUGH = 30;

export const isSame = (a: unknown, b: unknown, depth = 0): boolean => {
  if (a === b || Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  // A value that contains itself. Everything on the way here was the same.
  if (depth > DEEP_ENOUGH) return true;
  const deeper = (x: unknown, y: unknown) => isSame(x, y, depth + 1);
  if (isBag(a) && isBag(b) && Array.isArray(a) === Array.isArray(b)) {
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
    const bytes = (view: ArrayBufferView) => [
      ...new Uint8Array(view.buffer, view.byteOffset, view.byteLength),
    ];
    return deeper(bytes(a), bytes(b as ArrayBufferView));
  }
  return deeper({ ...a }, { ...b });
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
  /** The part of it that is saved: what `partialize` returns. */
  slice: unknown;
  /** What the storage would give back. */
  back: unknown;
  /** `false` while nothing is saved, so there is nothing to compare with. */
  hasSaved: boolean;
}

/** Every value, one below the other. */
export const compare = ({ app, slice, back, hasSaved }: Sides): Row[] => {
  const rows: Row[] = [];
  const parents = new Set<unknown>();

  const leaf = (
    path: Path,
    sides: Omit<Sides, "hasSaved">,
    isLeftOut: boolean,
  ): Row => {
    const isOff = hasSaved && !isLeftOut && !isSame(sides.slice, sides.back);
    return {
      path,
      key: path.at(-1) ?? "value",
      app: sides.app,
      back: sides.back,
      isOff,
      isOtherKind:
        isOff &&
        sides.back !== undefined &&
        kindOf(sides.slice) !== kindOf(sides.back),
      isLeftOut,
    };
  };

  const walk = (
    path: Path,
    sides: Omit<Sides, "hasSaved">,
    isLeftOut: boolean,
  ) => {
    const value = sides.app === undefined ? sides.slice : sides.app;
    // An empty list is a value: it can be missing in the storage like any other.
    const canOpen =
      isBag(value) &&
      Object.keys(value).length > 0 &&
      !parents.has(value) &&
      (isLeftOut || isBag(sides.slice)) &&
      (sides.back === undefined || isBag(sides.back));
    if (!canOpen) {
      if (!isAction(value)) rows.push(leaf(path, sides, isLeftOut));
      return;
    }
    if (path.length > 0) {
      rows.push({
        path,
        key: path.at(-1)!,
        isGroup: true,
        app: value,
        isLeftOut,
      });
    }
    parents.add(value);
    const [a, s, b] = [sides.app, sides.slice, sides.back].map((side) =>
      isBag(side) ? side : undefined,
    );
    const keys = new Set([a, s, b].flatMap((bag) => Object.keys(bag ?? {})));
    for (const key of keys) {
      walk(
        [...path, key],
        { app: a?.[key], slice: s?.[key], back: b?.[key] },
        isLeftOut || !(key in (s ?? {}) || key in (b ?? {})),
      );
    }
    parents.delete(value);
  };

  walk([], { app, slice, back }, false);
  return rows;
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
