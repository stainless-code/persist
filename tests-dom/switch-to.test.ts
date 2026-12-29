import { combineReducers, configureStore, createSlice } from "@reduxjs/toolkit";
import { createAtom, Store } from "@tanstack/store";
import { atom, createStore as createJotaiStore } from "jotai/vanilla";
import { makeAutoObservable, observable, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy, snapshot } from "valtio/vanilla";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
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
  /** Empties the store, the way its docs say. */
  reset: () => unknown;
  persist: (options: PersistOptions<Prefs, Slice>) => PersistApi<any, any>;
}

const plain = (state: unknown) => JSON.parse(JSON.stringify(state));

const STORES: Record<string, () => Case> = {
  "a TanStack Store": () => {
    const store = new Store(fresh());
    return {
      read: () => plain(store.state),
      change: (fields) => store.setState((all) => ({ ...all, ...fields })),
      reset: () => store.setState(fresh),
      persist: (options) => persistTanStack(store, options),
    };
  },
  "a TanStack atom": () => {
    const store = createAtom(fresh());
    return {
      read: () => plain(store.get()),
      change: (fields) => store.set((all) => ({ ...all, ...fields })),
      reset: () => store.set(fresh()),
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
      reset: () => store.setState(store.getInitialState(), true),
      persist: (options) => persistZustand(store, options as never),
    };
  },
  Jotai: () => {
    const store = createJotaiStore();
    const prefs = atom(fresh());
    return {
      read: () => plain(store.get(prefs)),
      change: (fields) => store.set(prefs, (all) => ({ ...all, ...fields })),
      reset: () => store.set(prefs, fresh()),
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
      reset: () => Object.assign(state, fresh()),
      persist: (options) => persistProxy(state, options),
    };
  },
  "a MobX object": () => {
    const state = observable(fresh());
    return {
      read: () => plain(toJS(state)),
      change: (fields) => Object.assign(state, fields),
      reset: () => Object.assign(state, fresh()),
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
      reset: () => Object.assign(model, fresh()),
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
      reset: () => store.$reset(),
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
        reset: fresh,
      },
    });
    const store = configureStore({
      reducer: persistableReducer(slice.reducer),
    });
    return {
      read: () => plain(store.getState()),
      change: (fields) => store.dispatch(slice.actions.change(fields)),
      reset: () => store.dispatch(slice.actions.reset()),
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
    theme: "dark",
    notes: ["by a"],
    secret: "of a",
    editor: { size: 8 },
  };

  it("with nothing saved starts from the start", async () => {
    const { api, change, read, reset } = await open();
    change(typed);
    await settle();
    await api.switchTo("b", reset);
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
    const { api, change, read, reset } = await open();
    change(typed);
    await api.switchTo("b", reset);
    expect(read()).toEqual({ ...START, theme: "blue" });
  });

  it("saves nothing over an entry that can’t be read", async () => {
    save("b", { theme: "blue" });
    const errors: unknown[] = [];
    const { api, change, read, reset } = await open({
      migrate: () => {
        throw new Error("broken");
      },
      onError: (error) => errors.push(error),
      version: 0,
    });
    localStorage.setItem("b", '{"state":{"theme":"blue"},"version":7}');
    const raw = localStorage.getItem("b");
    change(typed);
    await api.switchTo("b", reset);
    await settle();
    expect(errors).toHaveLength(1);
    expect(read()).toEqual(START);
    expect(localStorage.getItem("b")).toBe(raw);
  });

  it("finds everything again when they come back", async () => {
    const { api, change, read, reset } = await open();
    change(typed);
    await api.switchTo("b", reset);
    change({ notes: ["by b"] });
    await api.switchTo("a", reset);
    expect(read()).toEqual({ ...START, ...typed, secret: "" });
    await api.switchTo("b", reset);
    expect(read()).toEqual({ ...START, notes: ["by b"] });
    await api.switchTo("c", reset);
    expect(read()).toEqual(START);
  });

  it("leaves the last change to the one who made it", async () => {
    const { api, change, read, reset } = await open({ throttleMs: 20 });
    change({ notes: ["by a"] });
    await api.switchTo("b", reset);
    expect(saved("a")?.notes).toEqual(["by a"]);
    await settle(40);
    expect(saved("b")).toBeUndefined();
    expect(read()).toEqual(START);
  });

  it("leaves a change right before the call to the last one, and one right after to nobody", async () => {
    const { api, change, read, reset } = await open();
    change({ notes: ["by a"] });
    const switched = api.switchTo("b", reset);
    change({ notes: ["by nobody"] });
    await switched;
    await settle();
    expect(saved("a")?.notes).toEqual(["by a"]);
    expect(saved("b")).toBeUndefined();
    expect(read()).toEqual(START);
  });

  it("starts from the start when the last one’s state was loaded", async () => {
    save("a", { theme: "dark", notes: ["by a"] });
    const { api, read, reset } = await open();
    expect(read()).toMatchObject({ notes: ["by a"] });
    await api.switchTo("b", reset);
    await settle();
    expect(read()).toEqual(START);
    expect(saved("b")).toBeUndefined();
  });
});

it("warns during development when `reset` has left the last user’s state", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const store = createStore(() => fresh());
  const api = persistZustand(store, { name: "a" });
  stop.push(() => api.destroy());
  await settle();
  const reset = () => store.setState(store.getInitialState(), true);
  // Nobody has changed anything: that is how a guest logs in.
  await api.switchTo("b", reset);
  store.setState({ theme: "dark" });
  await api.switchTo("c", reset);
  expect(warn).not.toHaveBeenCalled();
  store.setState({ theme: "dark" });
  await api.switchTo("d", () => {});
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain("didn't change the state");
  vi.unstubAllEnvs();
});
