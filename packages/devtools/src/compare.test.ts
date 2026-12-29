import { describe, expect, it } from "bun:test";

import { compare, copyOf, isSame, itemsOn, kindOf, put, show } from "./compare";

const off = (app: unknown, after: unknown, slice = app) =>
  compare({ app, after, slice, saved: after })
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
      after: JSON.parse(JSON.stringify(state)),
      slice: state,
      saved: undefined,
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
      after: { pages: 1, secret: { token: "" } },
      slice: { pages: 1 },
      saved: { pages: 1 },
    });
    expect(rows.filter((row) => row.isOff)).toEqual([]);
    expect(rows.find((row) => row.key === "token")?.isLeftOut).toBe(true);
    expect(rows.some((row) => row.key === "add")).toBe(false);
  });

  it("finds a default that comes back after the app deleted it", () => {
    expect(off({ b: 3 }, { a: 1, b: 3 })).toEqual(["a"]);
    const rows = compare({
      app: { b: 3 },
      after: { a: 1, b: 3 },
      slice: { b: 3 },
      saved: { b: 3 },
    });
    expect(rows.find((row) => row.isOff)?.key).toBe("a");
  });

  it("tells what the app changes from what wasn’t written", () => {
    const rows = compare({
      app: { items: [1, 2, 3], note: "new" },
      after: { items: [3], note: "old" },
      slice: { items: [3], note: "new" },
      saved: { items: [3], note: "old" },
    });
    expect(
      rows
        .filter((row) => row.isOff)
        .map((row) => [row.path.join("."), row.isWritten]),
    ).toEqual([
      ["items.0", true],
      ["items.1", true],
      ["items.2", true],
      ["note", false],
    ]);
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
      [new Uint8Array([1]).buffer, new Uint8Array([2]).buffer],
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
    expect(isSame([], new Array(3))).toBe(false);
    // Nobody can look into these, so nobody can say that they are the same.
    expect(isSame(new WeakMap(), new WeakMap())).toBe(false);
  });
});

describe("a value that contains itself in many ways", () => {
  it("is compared once", () => {
    const make = () => {
      const node: Record<string, unknown> = {};
      node.x = node;
      node.y = node;
      return { node };
    };
    expect(isSame(make(), make())).toBe(true);
    expect(isSame(make(), { node: { x: 1, y: 2 } })).toBe(false);
    expect(copyOf(make())).toEqual(make());
  });
});

describe("a part that is reached in very many ways", () => {
  it("ends", () => {
    let node: object = { end: 1 };
    for (let depth = 0; depth < 40; depth++) node = { a: node, b: node };
    expect(off({ node }, { node: copyOf(node) })).toEqual([]);
  });
});

describe("a list and an object with the same keys", () => {
  it("are different", () => {
    expect(off({ a: [1] }, { a: { 0: 1 } })).toEqual(["a"]);
    expect(off({ a: new Array(3) }, { a: [] })).toEqual(["a"]);
  });
});

describe("a file", () => {
  it("is a guess when its size and type are the same", () => {
    const rows = compare({
      app: { photo: new Blob(["a"]) },
      after: { photo: new Blob(["b"]) },
      slice: {},
      saved: {},
    });
    const [sure] = compare({
      app: { photo: new Blob(["a"]) },
      after: { photo: new Blob(["bb"]) },
      slice: { photo: 1 },
      saved: {},
    });
    expect(rows[0]).toMatchObject({ isOff: false, isGuess: true });
    expect(sure).toMatchObject({ isOff: true, isGuess: false });
  });
});

describe("copyOf", () => {
  it("keeps the length of a list, and copies dates, maps and sets", () => {
    const value = { a: new Array(3), d: new Date(1), m: new Map([[1, {}]]) };
    const copy = copyOf(value);
    expect(copy).toEqual(value);
    expect(copy.a).toHaveLength(3);
    expect(copy.d).not.toBe(value.d);
    expect(copy.m.get(1)).not.toBe(value.m.get(1)!);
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

describe("itemsOn", () => {
  it("is the list items on the way", () => {
    const item = { count: 1 };
    expect(itemsOn({ items: [item] }, ["items", "0", "count"])).toEqual([item]);
    expect(itemsOn({ a: { b: 1 } }, ["a", "b"])).toEqual([]);
    expect(itemsOn(["x"], ["0"])).toEqual(["x"]);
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
