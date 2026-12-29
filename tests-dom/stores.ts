import { configureStore, createSlice } from "@reduxjs/toolkit";
import { FormApi } from "@tanstack/form-core";
import { createAtom, Store } from "@tanstack/store";
import { atom, createStore as createJotaiStore } from "jotai/vanilla";
import { makeAutoObservable, observable, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { createFormControl } from "react-hook-form";
import { proxy, snapshot } from "valtio/vanilla";
import { afterEach, beforeEach, expect, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistAtom as persistJotaiAtom } from "../src/adapters/sources/jotai";
import { persistObservable } from "../src/adapters/sources/mobx";
import { persistStore as persistPinia } from "../src/adapters/sources/pinia";
import { persistForm as persistHookForm } from "../src/adapters/sources/react-hook-form";
import {
  persistableReducer,
  persistStore as persistRedux,
} from "../src/adapters/sources/redux";
import { persistForm as persistTanStackForm } from "../src/adapters/sources/tanstack-form";
import {
  persistAtom as persistTanStackAtom,
  persistStore as persistTanStack,
} from "../src/adapters/sources/tanstack-store";
import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import type {
  PersistApi,
  PersistOptions,
  StateStorage,
} from "../src/core/persist-core";

// One of each kind, with the same state, for the tests that go through all of them.

export interface Prefs {
  theme: string;
  notes: string[];
  /** Is never saved. */
  secret: string;
  editor: { size: number };
}
export type Slice = Partial<Omit<Prefs, "secret">>;

export const START: Prefs = {
  theme: "light",
  notes: [],
  secret: "",
  editor: { size: 2 },
};
export const fresh = () => structuredClone(START);
export const settle = (ms = 5) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** An empty storage for each test, and a clock that goes on to the next timer by itself. */
export const startFresh = () => {
  beforeEach(() => {
    localStorage.clear();
    vi.useFakeTimers().setTimerTickMode("nextTimerAsync");
  });
  afterEach(() => {
    vi.useRealTimers();
  });
};

export const saved = (name: string): Slice | undefined => {
  const raw = localStorage.getItem(name);
  return raw ? JSON.parse(raw).state : undefined;
};
export const save = (name: string, state: Slice) =>
  localStorage.setItem(name, JSON.stringify({ state, version: 0 }));

export interface Case {
  /** What the app sees, without its functions. */
  read: () => unknown;
  /** Changes some fields, the way this library wants it. */
  change: (fields: Partial<Prefs>) => void;
  /** Empties the store, the way its docs say. */
  reset: () => unknown;
  /** Its row in the guide, and what the names there stand for. */
  guide: string;
  scope: Record<string, unknown>;
  persist: (options: PersistOptions<Prefs, Slice>) => PersistApi<any, any>;
}

const plain = (state: unknown) => JSON.parse(JSON.stringify(state));

export const STORES: Record<string, () => Case> = {
  "a TanStack Store": () => {
    const store = new Store(fresh());
    return {
      read: () => plain(store.state),
      change: (fields) => store.setState((all) => ({ ...all, ...fields })),
      guide: "TanStack Store",
      scope: { store },
      reset: () => store.setState(fresh),
      persist: (options) => persistTanStack(store, options),
    };
  },
  "a TanStack atom": () => {
    const store = createAtom(fresh());
    return {
      read: () => plain(store.get()),
      change: (fields) => store.set((all) => ({ ...all, ...fields })),
      guide: "",
      scope: { store },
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
      guide: "Zustand",
      scope: { store },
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
      guide: "Jotai",
      scope: { prefsAtom: prefs, store },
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
      guide: "Valtio, MobX",
      scope: { state },
      reset: () => Object.assign(state, fresh()),
      persist: (options) => persistProxy(state, options),
    };
  },
  "a MobX object": () => {
    const state = observable(fresh());
    return {
      read: () => plain(toJS(state)),
      change: (fields) => Object.assign(state, fields),
      guide: "Valtio, MobX",
      scope: { state },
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
      guide: "Valtio, MobX",
      scope: { state: model },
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
      guide: "Pinia",
      scope: { store },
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
      guide: "Redux",
      scope: { reset: slice.actions.reset, store },
      reset: () => store.dispatch(slice.actions.reset()),
      persist: (options) => persistRedux(store, options as never),
    };
  },
};

/** A form decides itself what it saves. */
const asForm = ({ partialize: _, ...options }: PersistOptions<Prefs, Slice>) =>
  ({ ...options, fields: ["theme", "notes", "editor"] }) as any;

export const FORMS: Record<string, () => Case> = {
  "a React Hook Form": () => {
    const form = createFormControl<Prefs>({ defaultValues: fresh() });
    return {
      read: () => plain(form.getValues()),
      change: (fields) => {
        for (const [field, value] of Object.entries(fields))
          form.setValue(field as "theme", value as string);
      },
      guide: "A form",
      scope: { form },
      reset: () => form.reset(fresh()),
      persist: (options) => persistHookForm(form, asForm(options)),
    };
  },
  "a TanStack Form": () => {
    const form = new FormApi({ defaultValues: fresh() });
    form.mount();
    return {
      read: () => plain(form.state.values),
      change: (fields) => {
        for (const [field, value] of Object.entries(fields))
          form.setFieldValue(field as "theme", value as string);
      },
      guide: "A form",
      scope: { form },
      reset: () => form.reset(fresh()),
      persist: (options) => persistTanStackForm(form, asForm(options)),
    };
  },
};

/** `localStorage`, but it answers later. */
export const slow = (ms: number): StateStorage => {
  const later = async <T>(work: () => T) => {
    await settle(ms);
    return work();
  };
  return {
    getItem: (name) => later(() => localStorage.getItem(name)),
    removeItem: (name) => later(() => localStorage.removeItem(name)),
    setItem: (name, raw) => later(() => localStorage.setItem(name, raw)),
  };
};
export const STORAGES = [
  ["at once", undefined, undefined],
  ["at once, throttled", undefined, 10],
  ["later", 3, undefined],
  ["later, throttled", 3, 10],
] as const;
