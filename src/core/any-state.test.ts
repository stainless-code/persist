import { afterEach, describe, expect, it } from "bun:test";

import { Store } from "@tanstack/store";
import { observable, runInAction, toJS } from "mobx";
import { createStore as createRedux } from "redux";
import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import { serovalCodec } from "../adapters/codecs/seroval";
import { persistObservable } from "../adapters/sources/mobx";
import {
  persistableReducer,
  persistStore as persistRedux,
} from "../adapters/sources/redux";
import { persistStore as persistTanStack } from "../adapters/sources/tanstack-store";
import { persistProxy } from "../adapters/sources/valtio";
import { persistStore } from "../adapters/sources/zustand";
import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import {
  createJSONStorage,
  createStorage,
  persistSource,
} from "./persist-core";
import type { PersistApi, PersistOptions } from "./persist-core";

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

interface Handle {
  get: () => unknown;
  set: (state: any) => void;
  persist: (options: PersistOptions<any, any>) => PersistApi<any, any>;
}
/** Those that take a list. The state of a Pinia store is always an object. */
const LISTS: Record<string, (start: any) => Handle> = {
  "TanStack Store": (start) => {
    const store = new Store(start);
    return {
      get: () => store.state,
      set: (state) => store.setState(() => state),
      persist: (options) => persistTanStack(store, options),
    };
  },
  Redux: (start) => {
    const reducer = (state = start, action: any) =>
      action.type === "set" ? action.state : state;
    const store = createRedux(persistableReducer(reducer) as any);
    return {
      get: store.getState,
      set: (state) => void store.dispatch({ type: "set", state } as any),
      persist: (options) => persistRedux(store as any, options),
    };
  },
  Zustand: (start) => {
    const store = createStore<any>(() => start);
    return {
      get: store.getState,
      set: (state) => store.setState(state, true),
      persist: (options) => persistStore(store, options),
    };
  },
  Valtio: (start) => {
    const state = proxy(start);
    return {
      get: () => [...state],
      set: (next) => void state.splice(0, state.length, ...next),
      persist: (options) => persistProxy(state, options),
    };
  },
  MobX: (start) => {
    const state = observable(start);
    return {
      get: () => toJS(state),
      set: (next) => runInAction(() => state.replace(next)),
      persist: (options) => persistObservable(state, options),
    };
  },
};
/** Those that take any value. */
const VALUES = Object.fromEntries(
  ["TanStack Store", "Redux", "Zustand"].map((name) => [name, LISTS[name]!]),
);

/** Loads `saved` into a store that starts with `start`. */
const load = async (
  make: (start: any) => Handle,
  start: unknown,
  saved: unknown,
  options: Partial<PersistOptions<any, any>> = {},
  hasSeroval = false,
) => {
  const memory = new MemoryStorage();
  const storage = hasSeroval
    ? createStorage<any>(() => memory, serovalCodec())!
    : createJSONStorage<any>(() => memory)!;
  void storage.setItem("app", { state: saved, version: 0, timestamp: 1 });
  const before = memory.getItem("app");
  const heard: string[] = [];
  const store = make(start);
  const api = store.persist({
    name: "app",
    storage,
    onError: (error, { phase }) =>
      heard.push(`${phase}: ${(error as Error).message}`),
    ...options,
  });
  ends.push(api.destroy);
  await wait();
  expect(api.hasHydrated()).toBe(true);
  const entry = () => (storage.getItem("app") as any)?.state;
  const version = () => (storage.getItem("app") as any)?.version;
  return {
    ...store,
    api,
    heard,
    entry,
    version,
    isSame: () => memory.getItem("app") === before,
  };
};

describe("a state that isn’t an object", () => {
  for (const [name, make] of Object.entries(LISTS))
    it(`comes back as it was saved: a list, with ${name}`, async () => {
      for (const start of [[], ["bread", "butter", "jam"]]) {
        const { get, set, heard, entry, api } = await load(make, start, [
          "milk",
        ]);
        expect(get()).toEqual(["milk"]);
        set(["milk", "tea"]);
        expect(await api.flush()).toBe(true);
        expect(entry()).toEqual(["milk", "tea"]);
        expect(heard).toEqual([]);
      }
    });

  for (const [name, make] of Object.entries(VALUES)) {
    const values: [unknown, unknown][] = [
      [0, 5],
      ["", "dark"],
      [false, true],
      [null, { id: 1 }],
      ["dark", null],
      [1, null],
      [null, ["milk"]],
      ["one", 2],
    ];
    for (const [start, saved] of values)
      it(`comes back as it was saved: ${JSON.stringify(saved)} over ${JSON.stringify(start)}, with ${name}`, async () => {
        const { get, heard } = await load(make, start, saved);
        expect(get()).toEqual(saved);
        expect(heard).toEqual([]);
      });

    it(`comes back as it was saved: a Map, a Set and a Date, with ${name}`, async () => {
      const values: [unknown, unknown][] = [
        [new Map(), new Map([["a", 1]])],
        [new Set(["x"]), new Set(["a"])],
        [new Date(0), new Date(5)],
      ];
      for (const [start, saved] of values) {
        const { get, heard } = await load(make, start, saved, {}, true);
        expect(get()).toEqual(saved);
        expect(heard).toEqual([]);
      }
    });
  }
});

describe("what is saved, over the state", () => {
  const mock = (start: any): Handle => {
    const source = createMockSource(start);
    return {
      get: source.getState,
      set: (state) => source.setState(() => state),
      persist: (options) => persistSource(source, options),
    };
  };

  it("goes field by field for objects, one level deep, as always", async () => {
    const start = { theme: "light", filter: { a: 1 }, act() {} };
    const { get } = await load(mock, start, { filter: { b: 2 } });
    expect(get()).toEqual({ theme: "light", filter: { b: 2 }, act: start.act });
  });

  it("goes field by field over an object of a class, too", async () => {
    class Prefs {
      theme = "light";
      menu = true;
    }
    const { get } = await load(mock, new Prefs(), { theme: "dark" });
    expect(get()).toEqual({ theme: "dark", menu: true });
  });

  const others: [string, unknown, unknown][] = [
    ["a list, and the state is an object", { items: [] }, ["milk"]],
    ["an object, and the state is a list", ["bread"], { items: ["milk"] }],
    ["a text, and the state is an object", { token: "" }, "secret"],
    ["a number, and the state is a list", [], 5],
    ["what JSON makes of a Map", new Map([["a", 1]]), new Map([["b", 2]])],
  ];
  for (const [what, start, saved] of others)
    it(`isn’t loaded when it is of another kind: ${what}`, async () => {
      const { get, heard, isSame, set, api, entry } = await load(
        mock,
        start,
        saved,
      );
      expect(get()).toBe(start);
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatch(/^hydrate: .*`merge`/);
      expect(isSame()).toBe(true);
      const next = Array.isArray(start) ? ["new"] : { new: true };
      set(next);
      expect(await api.flush()).toBe(true);
      expect(entry()).toEqual(next);
    });

  it("leaves the state as it is, and is no fault, when there was nothing to save", async () => {
    for (const start of [{ draft: "" }, ["bread"]])
      for (const saved of [null, false, 0, ""]) {
        const { get, heard, isSame } = await load(mock, start, saved, {
          partialize: () => saved,
        });
        expect(get()).toBe(start);
        expect(heard).toEqual([]);
        expect(isSame()).toBe(true);
      }
  });

  it("goes field by field over a class that names itself", async () => {
    class Prefs {
      theme = "light";
      menu = true;
      get [Symbol.toStringTag]() {
        return "Prefs";
      }
    }
    for (const make of [mock, LISTS.Zustand!]) {
      const { get, heard } = await load(make, new Prefs(), { theme: "dark" });
      expect({ ...(get() as Prefs) }).toEqual({ theme: "dark", menu: true });
      expect(heard).toEqual([]);
    }
  });

  it("isn’t loaded when 0.8.0 has made an object of a text, a number or a boolean", async () => {
    const all: [unknown, unknown][] = [
      ["", { 0: "h", 1: "i" }],
      ["", {}],
      [0, {}],
      [false, {}],
    ];
    for (const [start, saved] of all) {
      const { get, set, heard, entry } = await load(mock, start, saved);
      expect(get()).toBe(start);
      expect(heard).toHaveLength(1);
      set("new");
      expect(entry()).toBe("new");
    }
  });

  it("is loaded over a text or `null` when it is a real object or a list", async () => {
    const all: [unknown, unknown][] = [
      ["", { token: "secret" }],
      ["", { 0: "a", name: "b" }],
      ["", { 1: "a" }],
      ["", ["milk"]],
      ["", []],
      [null, {}],
      [null, { 0: "a" }],
    ];
    for (const [start, saved] of all) {
      const { get, heard } = await load(mock, start, saved);
      expect(get()).toEqual(saved);
      expect(heard).toEqual([]);
    }
  });

  it("is migrated to nothing with `null`: the state stays, under the new version", async () => {
    const start = { theme: "light" };
    const { get, heard, api, entry, version } = await load(
      mock,
      start,
      { theme: "dark" },
      { version: 1, migrate: () => null },
    );
    expect(await api.flush()).toBe(true);
    expect(get()).toEqual(start);
    expect(entry()).toEqual(start);
    expect(version()).toBe(1);
    expect(heard).toEqual([]);
  });

  it("adds no `length` to a Valtio object when a `merge` returns a list", async () => {
    const state = proxy<Record<string, unknown>>({ menu: true });
    const make = (): Handle => ({
      get: () => ({ ...state }),
      set: (next) => void Object.assign(state, next),
      persist: (options) => persistProxy(state, options),
    });
    const { get } = await load(make, undefined, ["milk"], {
      merge: (saved) => saved,
    });
    expect(get()).toEqual({ menu: true, 0: "milk" });
  });

  it("is loaded from a `partialize` that returns a text, with a `merge` of the app", async () => {
    const { get, set, heard, entry } = await load(
      mock,
      { token: "", menu: true },
      "secret",
      {
        partialize: ({ token }) => token,
        merge: (token, state) => ({ ...state, token }),
      },
    );
    expect(get()).toEqual({ token: "secret", menu: true });
    expect(heard).toEqual([]);
    set({ token: "new", menu: true });
    expect(entry()).toBe("new");
  });
});
