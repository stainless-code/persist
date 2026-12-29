import { combineReducers, configureStore, createSlice } from "@reduxjs/toolkit";
import { createAtom, Store } from "@tanstack/store";
import { atom, createStore as createJotaiStore } from "jotai/vanilla";
import { isObservableArray, makeAutoObservable, observable, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy, ref, snapshot } from "valtio/vanilla";
import { proxyMap, proxySet } from "valtio/vanilla/utils";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistAtom as persistJotaiAtom } from "../src/adapters/sources/jotai";
import { persistObservable } from "../src/adapters/sources/mobx";
import { persistStore as persistPinia } from "../src/adapters/sources/pinia";
import {
  persistableReducer,
  persistStore as persistRedux,
} from "../src/adapters/sources/redux";
import {
  persistAtom as persistTanStackAtom,
  persistStore as persistTanStack,
} from "../src/adapters/sources/tanstack-store";
import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import type { PersistApi, PersistOptions } from "../src/core/persist-core";

interface Prefs {
  theme: string;
  notes: string[];
  /** Is never saved. */
  secret: string;
  editor: { size: number };
  extra?: string;
}
type Slice = Partial<Omit<Prefs, "secret">>;

const START: Prefs = {
  theme: "light",
  notes: [],
  secret: "",
  editor: { size: 2 },
};
const fresh = () => structuredClone(START);
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const saved = (name: string): Slice | undefined => {
  const raw = localStorage.getItem(name);
  return raw ? JSON.parse(raw).state : undefined;
};
const save = (name: string, state: Slice) =>
  localStorage.setItem(name, JSON.stringify({ state, version: 0 }));

interface Case {
  /** What the app sees, without its functions. */
  read: () => unknown;
  /** Changes some fields, the way this library wants it. */
  change: (fields: Partial<Prefs>) => void;
  persist: (options: PersistOptions<Prefs, Slice>) => PersistApi<any, any>;
}

const plain = (state: unknown) => JSON.parse(JSON.stringify(state));

const STORES: Record<string, () => Case> = {
  "a TanStack Store": () => {
    const store = new Store(fresh());
    return {
      read: () => plain(store.state),
      change: (fields) => store.setState((all) => ({ ...all, ...fields })),
      persist: (options) => persistTanStack(store, options),
    };
  },
  "a TanStack atom": () => {
    const store = createAtom(fresh());
    return {
      read: () => plain(store.get()),
      change: (fields) => store.set((all) => ({ ...all, ...fields })),
      persist: (options) =>
        persistTanStackAtom(store, {
          merge: (persisted, all) => ({ ...all, ...(persisted as Slice) }),
          ...options,
        }),
    };
  },
  Zustand: () => {
    const store = createStore<Prefs & { shout: () => void }>((set) => ({
      ...fresh(),
      shout: () => set(({ theme }) => ({ theme: theme.toUpperCase() })),
    }));
    return {
      read: () => {
        expect(store.getState().shout).toBeTypeOf("function");
        return plain(store.getState());
      },
      change: (fields) => store.setState(fields),
      persist: (options) => persistZustand(store, options as never),
    };
  },
  Jotai: () => {
    const store = createJotaiStore();
    const prefs = atom(fresh());
    return {
      read: () => plain(store.get(prefs)),
      change: (fields) => store.set(prefs, (all) => ({ ...all, ...fields })),
      persist: (options) =>
        persistJotaiAtom(store as never, prefs, {
          merge: (persisted, all) => ({ ...all, ...(persisted as Slice) }),
          ...options,
        }),
    };
  },
  Valtio: () => {
    const state = proxy(fresh());
    return {
      read: () => plain(snapshot(state)),
      change: ({ notes, ...fields }) => {
        Object.assign(state, fields);
        if (notes) state.notes.splice(0, Infinity, ...notes);
      },
      persist: (options) => persistProxy(state, options),
    };
  },
  "a MobX object": () => {
    const state = observable(fresh());
    return {
      read: () => plain(toJS(state)),
      change: (fields) => Object.assign(state, fields),
      persist: (options) => persistObservable(state, options),
    };
  },
  "a MobX class": () => {
    class Model {
      theme = "light";
      notes: string[] = [];
      secret = "";
      editor = { size: 2 };
      constructor() {
        makeAutoObservable(this);
      }
      get count() {
        return this.notes.length;
      }
    }
    const model = new Model();
    return {
      read: () => {
        expect(model.count).toBe(model.notes.length);
        return plain(toJS(model));
      },
      change: (fields) => Object.assign(model, fields),
      persist: (options) => persistObservable<Prefs, Slice>(model, options),
    };
  },
  "a Pinia option store": () => {
    const store = defineStore("prefs", { state: fresh })(createPinia());
    return {
      read: () => plain(store.$state),
      change: ({ notes, ...fields }) => {
        Object.assign(store.$state, fields);
        if (notes) store.notes.splice(0, Infinity, ...notes);
      },
      persist: (options) => persistPinia(store, options as never),
    };
  },
  Redux: () => {
    const slice = createSlice({
      name: "prefs",
      initialState: fresh,
      reducers: {
        change: (state, action: { payload: Partial<Prefs> }) => {
          Object.assign(state, action.payload);
        },
      },
    });
    const store = configureStore({
      reducer: persistableReducer(slice.reducer),
    });
    return {
      read: () => plain(store.getState()),
      change: (fields) => store.dispatch(slice.actions.change(fields)),
      persist: (options) => persistRedux(store, options as never),
    };
  },
};

let stop: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const end of stop) end();
  stop = [];
});

describe.each(Object.entries(STORES))("the next user in %s", (_, make) => {
  const open = async (
    options: Partial<PersistOptions<Prefs, Slice>> = {},
    name = "a",
  ) => {
    const store = make();
    const api = store.persist({
      name,
      partialize: ({ secret: _, ...rest }) => rest,
      ...options,
    });
    stop.push(() => api.destroy());
    await settle();
    return { ...store, api };
  };
  const typed: Partial<Prefs> = {
    // First, since MobX tells nobody of a new field on a class.
    extra: "only a",
    theme: "dark",
    notes: ["by a"],
    secret: "of a",
    editor: { size: 8 },
  };

  it("with nothing saved starts from the start", async () => {
    const { api, change, read } = await open();
    change(typed);
    await settle();
    await api.switchTo("b");
    expect(read()).toEqual(START);
    await settle();
    expect(read()).toEqual(START);
    expect(saved("b")).toBeUndefined();
    expect(saved("a")).toMatchObject({ theme: "dark", notes: ["by a"] });

    change({ theme: "blue" });
    await settle();
    expect(saved("b")).toEqual({
      theme: "blue",
      notes: [],
      editor: { size: 2 },
    });
    expect(saved("a")).toMatchObject({ theme: "dark", notes: ["by a"] });
  });

  it("with a part saved gets that part, and nothing of the last one", async () => {
    save("b", { theme: "blue" });
    const { api, change, read } = await open();
    change(typed);
    await api.switchTo("b");
    expect(read()).toEqual({ ...START, theme: "blue" });
  });

  it("is saved again only after a change, so that `maxAge` counts from there", async () => {
    localStorage.setItem(
      "b",
      '{"state":{"theme":"blue"},"version":0,"timestamp":1}',
    );
    const raw = localStorage.getItem("b");
    const { api, change } = await open();
    change(typed);
    await api.switchTo("b");
    await settle();
    expect(localStorage.getItem("b")).toBe(raw);
    await api.rehydrate();
    await settle();
    expect(localStorage.getItem("b")).toBe(raw);
    change({ theme: "red" });
    await settle();
    expect(saved("b")).toMatchObject({ theme: "red" });
  });

  it("finds everything again when they come back", async () => {
    const { api, change, read } = await open();
    change(typed);
    await api.switchTo("b");
    change({ notes: ["by b"] });
    await api.switchTo("a");
    expect(read()).toEqual({ ...START, ...typed, secret: "" });
    await api.switchTo("b");
    expect(read()).toEqual({ ...START, notes: ["by b"] });
    await api.switchTo("c");
    expect(read()).toEqual(START);
  });

  it("leaves the last change to the one who made it", async () => {
    const { api, change, read } = await open({ throttleMs: 20 });
    change({ notes: ["by a"] });
    await api.switchTo("b");
    expect(saved("a")?.notes).toEqual(["by a"]);
    await settle(40);
    expect(saved("b")).toBeUndefined();
    expect(read()).toEqual(START);
  });

  it("starts from the start when the last one’s state was loaded", async () => {
    save("a", { theme: "dark", notes: ["by a"], extra: "only a" });
    const { api, read } = await open();
    expect(read()).toMatchObject({ notes: ["by a"], extra: "only a" });
    await api.switchTo("b");
    await settle();
    expect(read()).toEqual(START);
    expect(saved("b")).toBeUndefined();
  });

  it("is saved under the name a change was made for, also with `setOptions`", async () => {
    const { api, change, read } = await open({ throttleMs: 20 });
    change({ notes: ["by a"] });
    await settle();
    api.setOptions({ name: "b" });
    await api.rehydrate();
    await settle(40);
    expect(saved("a")?.notes).toEqual(["by a"]);
    expect(saved("b")).toBeUndefined();
    // The state stays: a guest keeps the cart.
    expect(read()).toMatchObject({ notes: ["by a"] });
  });
});

describe("what a switch leaves as it was", () => {
  const open = async <T>(api: PersistApi<T, any>) => {
    stop.push(() => api.destroy());
    await settle();
    return api;
  };

  it("a part of a Valtio proxy, with its functions, its class and its `ref`", async () => {
    class Counter {
      count = 1;
      add() {
        this.count++;
      }
    }
    const element = ref({ id: "x" });
    const state = proxy({
      cart: {
        items: [{ count: 1 }],
        get total() {
          return this.items.length;
        },
      },
      counter: new Counter(),
      element,
      tags: proxySet(["start"]),
      prices: proxyMap([["tea", { eur: 3 }]]),
    });
    const { cart, counter } = state;
    const api = await open(persistProxy(state, { name: "a" }));
    state.cart.items.push({ count: 5 });
    state.cart.items[0]!.count = 9;
    state.counter.add();
    state.tags.add("a");
    state.prices.get("tea")!.eur = 9;
    state.prices.set("rum", { eur: 20 });
    await api.switchTo("b");
    expect(snapshot(state.cart)).toEqual({ items: [{ count: 1 }], total: 1 });
    expect(state.cart).toBe(cart);
    expect(state.counter).toBe(counter);
    expect(counter.count).toBe(1);
    expect(state.element).toBe(element);
    expect([...state.tags]).toEqual(["start"]);
    expect(plain([...state.prices])).toEqual([["tea", { eur: 3 }]]);
    // And everything can be changed again.
    counter.add();
    state.cart.items[0]!.count = 2;
    state.cart.items.push({ count: 1 });
    state.prices.get("tea")!.eur = 4;
    expect(counter.count).toBe(2);
    expect(state.cart.total).toBe(2);
    expect(state.cart.items[0]!.count).toBe(2);
    await api.switchTo("c");
    expect(state.cart.items).toHaveLength(1);
    expect(state.prices.get("tea")!.eur).toBe(3);
  });

  it("a part of a Valtio proxy that was replaced or removed", async () => {
    const list = ref([] as number[]);
    const start = {
      list,
      tags: proxySet(["start"]) as Set<string> | null,
      prices: proxyMap([["tea", { eur: 3 }]]) as Map<
        string,
        { eur: number }
      > | null,
      cart: { items: [1] } as { items: number[] } | null,
      seen: new Set(["start"]),
      day: new Date(5),
    };
    const state = proxy(start);
    const { cart } = state;
    const api = await open(
      persistProxy(state, { name: "a", partialize: () => ({}) }),
    );
    for (const next of ["b", "c"]) {
      state.list = [42] as never;
      state.tags = null;
      state.prices = null;
      state.cart!.items.push(2);
      state.cart = null;
      state.seen.add("of a");
      state.day.setTime(9);
      await api.switchTo(next);
      expect(state.list).toBe(list);
      expect([...state.tags!]).toEqual(["start"]);
      expect(plain([...state.prices!])).toEqual([["tea", { eur: 3 }]]);
      expect(state.cart).toBe(cart);
      expect(plain(state.cart)).toEqual({ items: [1] });
      expect([...state.seen]).toEqual(["start"]);
      expect(state.day.getTime()).toBe(5);
      state.tags!.add("new");
      state.prices!.set("rum", { eur: 9 });
      state.prices!.get("tea")!.eur = 4;
      expect(state.tags!.size).toBe(2);
      expect(state.prices!.get("tea")!.eur).toBe(4);
    }
  });

  it("a change of a Valtio proxy in the moment before a load", async () => {
    const state = proxy({ theme: "light", notes: [] as string[] });
    const api = await open(persistProxy(state, { name: "a" }));
    save("a", { theme: "dark" });
    // Not told yet when the load comes: it must not be taken for a part of it.
    api.onHydrate(() => {});
    void api.rehydrate();
    for (let tick = 0; tick < 8; tick++) {
      state.notes.push(String(tick));
      await Promise.resolve();
    }
    await settle();
    expect(saved("a")?.notes).toEqual([..."01234567"]);
  });

  it("a Valtio state that contains itself", async () => {
    interface Folder {
      name: string;
      parts: Folder[];
      parent?: Folder;
    }
    const start: Folder = { name: "all", parts: [] };
    start.parts.push({ name: "one", parts: [], parent: start });
    const state = proxy(start);
    const api = await open(
      persistProxy(state, {
        name: "a",
        partialize: ({ name }) => ({ name }),
      }),
    );
    state.name = "by a";
    state.parts[0]!.name = "by a";
    state.parts.push({ name: "by a", parts: [] });
    await api.switchTo("b");
    expect(state.name).toBe("all");
    expect(state.parts.map(({ name }) => name)).toEqual(["one"]);
    expect(state.parts[0]!.parent!.name).toBe("all");
  });

  it("the way from a MobX store to the one around it", async () => {
    class Cart {
      items: string[] = [];
      constructor(readonly root: object) {
        makeAutoObservable(this, { root: false } as never);
      }
    }
    const root = {};
    const cart = new Cart(root);
    const api = await open(persistObservable(cart, { name: "a" }));
    cart.items = ["by a"];
    await api.switchTo("b");
    expect(cart.items).toHaveLength(0);
    expect(isObservableArray(cart.items)).toBe(true);
    expect(cart.root).toBe(root);
  });

  it("a slice of Redux that the app added later", async () => {
    const theme = createSlice({
      name: "theme",
      initialState: "light",
      reducers: { set: (_, action: { payload: string }) => action.payload },
    });
    const late = createSlice({
      name: "late",
      initialState: { open: false },
      reducers: { open: () => ({ open: true }) },
    });
    const store = configureStore({
      reducer: persistableReducer(combineReducers({ theme: theme.reducer })),
    });
    const api = await open(persistRedux(store as never, { name: "a" }));
    store.replaceReducer(
      persistableReducer(
        combineReducers({ theme: theme.reducer, late: late.reducer }),
      ) as never,
    );
    store.dispatch(late.actions.open());
    await api.switchTo("b");
    expect(store.getState()).toEqual({ theme: "light", late: { open: false } });
  });
});
