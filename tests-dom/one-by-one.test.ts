import { createPinia, defineStore } from "pinia";
import { proxy, snapshot } from "valtio/vanilla";
import { describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistStore as persistPinia } from "../src/adapters/sources/pinia";
import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import { createStorage, jsonCodec } from "../src/core";
import type { PersistApi, PersistOptions } from "../src/core";
import { settle, slow, startFresh } from "./stores";

// `await a.switchTo(…); await b.switchTo(…)`, as most people write it.

startFresh();

interface State {
  notes: string[];
  cart: string[];
  theme?: string;
}
const empty = (): State => ({ notes: [], cart: [], theme: "light" });
interface Store {
  read: () => State;
  change: (fields: Partial<State>) => void;
  persist: (
    options: PersistOptions<State, Partial<State>>,
  ) => PersistApi<any, any>;
}
const plain = (state: unknown): State => JSON.parse(JSON.stringify(state));

const KINDS: Record<string, () => Store> = {
  "tells at once": () => {
    const store = createStore(empty);
    return {
      read: () => plain(store.getState()),
      change: (fields) => store.setState(fields),
      persist: (options) => persistZustand(store, options),
    };
  },
  "is Valtio": () => {
    const state = proxy(empty());
    return {
      read: () => plain(snapshot(state)),
      change: (fields) => void Object.assign(state, fields),
      persist: (options) => persistProxy(state, options),
    };
  },
  "is Pinia": () => {
    const store = defineStore("one", { state: empty })(createPinia());
    return {
      read: () => plain(store.$state),
      change: (fields) => void Object.assign(store.$state, fields),
      persist: (options) => persistPinia(store, options as never),
    };
  },
};
type Reset = () => void;
type Run = (
  a: PersistApi<any, any>,
  b: PersistApi<any, any>,
  resets: readonly Reset[],
  user: string,
) => Promise<unknown>;

const RESETS: Record<
  string,
  { isOneStore: boolean; of: (one: Reset, other: Reset) => Reset[] }
> = {
  "two parts, each resets the store": {
    isOneStore: true,
    of: (one) => [one, one],
  },
  "two parts, only the first resets": {
    isOneStore: true,
    of: (one) => [one, () => {}],
  },
  "two stores, each resets its own": {
    isOneStore: false,
    of: (one, other) => [one, other],
  },
  "two stores, the first resets both": {
    isOneStore: false,
    of: (one, other) => [() => (one(), other()), () => {}],
  },
  "two stores, each resets both": {
    isOneStore: false,
    of: (one, other) => [() => (one(), other()), () => (one(), other())],
  },
};
const WAYS: Record<string, Run> = {
  "one after the other": async (a, b, resets, user) => {
    await a.switchTo(`notes:${user}`, resets[0]!);
    await b.switchTo(`cart:${user}`, resets[1]!);
  },
  "all in one go": (a, b, resets, user) =>
    Promise.all([
      a.switchTo(`notes:${user}`, resets[0]!),
      b.switchTo(`cart:${user}`, resets[1]!),
    ]),
};
const entry = (name: string) =>
  JSON.parse(localStorage.getItem(name) ?? "null")?.state;

describe.each(Object.entries(KINDS))("a store that %s", (_, make) => {
  describe.each([
    ["at once", undefined, undefined],
    ["at once, throttled", undefined, 20],
    ["later", 3, undefined],
    ["later, throttled", 3, 20],
  ])("in a storage that answers %s", (__, ms, throttleMs) => {
    const storage = () =>
      createStorage<Partial<State>>(
        () => (ms ? slow(ms) : localStorage),
        jsonCodec(),
      );
    const open = (isOneStore: boolean) => {
      const one = make();
      const other = isOneStore ? one : make();
      const a = one.persist({
        name: "notes:A",
        partialize: ({ notes }) => ({ notes }),
        storage: storage(),
        throttleMs,
      });
      const b = other.persist({
        name: "cart:A",
        partialize: ({ cart }) => ({ cart }),
        storage: storage(),
        throttleMs,
      });
      return { a, b, one, other };
    };
    const seen = ({ one, other }: ReturnType<typeof open>) => [
      one.read().notes,
      other.read().cart,
    ];

    describe.each(Object.entries(RESETS))("%s", (___, { isOneStore, of }) => {
      it.each(Object.entries(WAYS))("%s", async (____, go) => {
        for (const isWaiting of [false, true]) {
          localStorage.clear();
          const all = open(isOneStore);
          const { a, b, one, other } = all;
          const resets = of(
            () => one.change(empty()),
            () => other.change(empty()),
          );
          await settle(20);
          one.change({ notes: ["A-note"] });
          other.change({ cart: ["A-cart"] });
          // Or the last change is still waiting when the first one switches.
          if (!isWaiting) await Promise.all([a.flush(), b.flush()]);
          await go(a, b, resets, "B");
          expect(seen(all)).toEqual([[], []]);
          one.change({ notes: ["B-note"] });
          other.change({ cart: ["B-cart"] });
          if (!isWaiting) await Promise.all([a.flush(), b.flush()]);
          await go(a, b, resets, "A");
          expect(seen(all)).toEqual([["A-note"], ["A-cart"]]);
          await go(a, b, resets, "B");
          expect(seen(all)).toEqual([["B-note"], ["B-cart"]]);
          await settle(60);
          expect(entry("notes:A")).toEqual({ notes: ["A-note"] });
          expect(entry("cart:A")).toEqual({ cart: ["A-cart"] });
          expect(entry("notes:B")).toEqual({ notes: ["B-note"] });
          expect(entry("cart:B")).toEqual({ cart: ["B-cart"] });
          expect([a.hasHydrated(), b.hasHydrated()]).toEqual([true, true]);
          a.destroy();
          b.destroy();
        }
      });
    });

    it("keeps a part that is the same for everybody, though `reset` empties it", async () => {
      const { a, b, one } = open(true);
      const settings = one.persist({
        name: "settings",
        partialize: ({ theme }) => ({ theme }),
        storage: storage(),
        throttleMs,
      });
      await settle(20);
      one.change({ notes: ["A-note"], theme: "dark" });
      const reset = () => one.change(empty());
      await WAYS["one after the other"]!(a, b, [reset, reset], "B");
      await settle(60);
      expect(one.read()).toEqual({ notes: [], cart: [], theme: "dark" });
      expect(settings.hasHydrated()).toBe(true);
      expect(entry("settings")).toEqual({ theme: "dark" });
      one.change({ theme: "blue" });
      await settle(60);
      expect(entry("settings")).toEqual({ theme: "blue" });
      expect(entry("notes:A")).toEqual({ notes: ["A-note"] });
      for (const api of [a, b, settings]) api.destroy();
    });

    it("mixes up nothing when somebody changes something in between", async () => {
      const { a, b, one, other } = open(false);
      const resetBoth = () => {
        one.change(empty());
        other.change(empty());
      };
      await settle(20);
      one.change({ notes: ["A-note"] });
      other.change({ cart: ["A-cart"] });
      await a.switchTo("notes:B", resetBoth);
      one.change({ notes: ["B-note"] });
      other.change({ cart: ["B-cart"] });
      await b.switchTo("cart:B", () => {});
      await settle(60);
      expect(entry("notes:A")).toEqual({ notes: ["A-note"] });
      expect(entry("cart:A")).toEqual({ cart: ["A-cart"] });
      expect(entry("notes:B")).toEqual({ notes: ["B-note"] });
      a.destroy();
      b.destroy();
    });
  });
});
