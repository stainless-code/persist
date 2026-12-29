import { describe, expect, it } from "bun:test";

import { compare, isSame, kindOf, put, show } from "./compare";

const off = (app: unknown, back: unknown, slice = app) =>
  compare({ app, slice, back, hasSaved: true })
    .filter((row) => row.isOff)
    .map((row) => row.path.join("."));

describe("compare", () => {
  it("finds nothing when the same comes back", () => {
    const state = { items: [{ name: "Mug", count: 1 }], note: null };
    expect(off(state, structuredClone(state))).toEqual([]);
  });

  it("finds values that are older, missing, or only in the storage", () => {
    expect(
      off({ items: [{ count: 2 }], theme: "dark" }, { items: [{ count: 1 }] }),
    ).toEqual(["items.0.count", "theme"]);
    expect(off({ a: 1 }, { a: 1, b: 2 })).toEqual(["b"]);
    expect(off({ items: [] }, {})).toEqual(["items"]);
    expect(off({ items: [] }, { items: [1] })).toEqual(["items"]);
  });

  it("says when a value comes back as something else", () => {
    const state = { since: new Date(0), tags: new Set(["a"]), size: NaN };
    const rows = compare({
      app: state,
      slice: state,
      back: JSON.parse(JSON.stringify(state)),
      hasSaved: true,
    });
    expect(rows.map((row) => [row.key, row.isOtherKind])).toEqual([
      ["since", true],
      ["tags", true],
      ["size", true],
    ]);
    expect(rows.map((row) => kindOf(row.back))).toEqual([
      "text",
      "an object",
      "nothing",
    ]);
  });

  it("doesn’t miss what `partialize` leaves out, nor the actions of a store", () => {
    const app = { pages: 1, secret: { token: "x" }, add() {} };
    const rows = compare({
      app,
      slice: { pages: 1 },
      back: { pages: 1 },
      hasSaved: true,
    });
    expect(rows.filter((row) => row.isOff)).toEqual([]);
    expect(rows.find((row) => row.key === "token")?.isLeftOut).toBe(true);
    expect(rows.some((row) => row.key === "add")).toBe(false);
  });

  it("compares nothing before something is saved", () => {
    const rows = compare({
      app: { a: 1 },
      slice: { a: 1 },
      back: undefined,
      hasSaved: false,
    });
    expect(rows).toMatchObject([{ key: "a", app: 1, isOff: false }]);
  });

  it("takes a state that is one value, and one that contains itself", () => {
    expect(off(5, 4)).toEqual([""]);
    const loop: Record<string, unknown> = { a: 1 };
    loop.self = loop;
    expect(off(loop, loop)).toEqual([]);
  });
});

describe("isSame", () => {
  it("looks into what isn’t a plain object", () => {
    const pairs = (): [unknown, unknown][] => [
      [new Date(1), new Date(2)],
      [new Map([["a", { b: 1 }]]), new Map([["a", { b: 2 }]])],
      [new Set([1]), new Set([2])],
      [new Uint8Array([1]), new Uint8Array([2])],
      [/a/u, /b/u],
      [new URL("https://a.test"), new URL("https://b.test")],
    ];
    const other = pairs();
    for (const [index, [a, b]] of pairs().entries()) {
      expect(isSame(a, other[index]![0])).toBe(true);
      expect(isSame(a, b)).toBe(false);
    }
    expect(isSame(0, -0)).toBe(true);
    expect(isSame(NaN, NaN)).toBe(true);
    expect(isSame([1], { 0: 1 })).toBe(false);
  });
});

describe("put", () => {
  it("copies what is on the way, and leaves the rest alone", () => {
    const state = { items: [{ count: 1 }, { count: 2 }], other: {} };
    const next = put(state, ["items", "0", "count"], 7) as typeof state;
    expect(next).toEqual({ items: [{ count: 7 }, { count: 2 }], other: {} });
    expect(state.items[0]!.count).toBe(1);
    expect(next.items[1]).toBe(state.items[1]!);
    expect(next.other).toBe(state.other);
    expect(put(1, [], 2)).toBe(2);
  });
});

describe("show", () => {
  it("is short", () => {
    expect(show("x".repeat(1000)).length).toBeLessThan(310);
    expect([new Map(), [], [1], {}, 1n, null, new Date(NaN)].map(show)).toEqual(
      ["Map(0)", "[]", "[…]", "{}", "1n", "null", "Invalid Date"],
    );
  });
});
