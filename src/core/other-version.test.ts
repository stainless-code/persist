import { afterEach, describe, expect, it } from "bun:test";

import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import { persistProxy } from "../adapters/sources/valtio";
import { persistStore } from "../adapters/sources/zustand";
import { createStorage, jsonCodec } from "./persist-core";
import type { PersistApi, PersistOptions } from "./persist-core";

interface State {
  books: string[];
  /** Isn't saved. */
  isMobile: boolean;
}
const start: State = { books: [], isMobile: false };
const OLD = '{"state":{"books":["a","b"]},"version":0,"timestamp":1}';
const wait = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

const STORES = {
  Zustand: () => {
    const store = createStore(() => start);
    return {
      get: store.getState,
      set: (fields: Partial<State>) => store.setState(fields),
      persist: (options: PersistOptions<any, any>): PersistApi<any, any> =>
        persistStore(store, options),
    };
  },
  // Tells a change a moment later.
  Valtio: () => {
    const state = proxy({ ...start });
    return {
      get: (): State => ({ ...state, books: [...state.books] }),
      set: (fields: Partial<State>) => void Object.assign(state, fields),
      persist: (options: PersistOptions<any, any>): PersistApi<any, any> =>
        persistProxy(state, options),
    };
  },
};

describe("data of another version, without `migrate`", () => {
  for (const [kind, make] of Object.entries(STORES))
    for (const isSlow of [false, true]) {
      const where = `with ${kind} and ${isSlow ? "a slow storage" : "localStorage"}`;
      const open = (text?: string) => {
        const items = new Map(text ? [["app", text]] : []);
        const answer = <T>(work: () => T): any =>
          isSlow ? wait(5).then(work) : work();
        const store = make();
        const attach = (options: Partial<PersistOptions<any, any>> = {}) => {
          const api = store.persist({
            name: "app",
            version: 1,
            partialize: ({ books }: State) => ({ books }),
            onError() {},
            storage: createStorage(
              () => ({
                getItem: (name) => answer(() => items.get(name) ?? null),
                setItem: (name, value) =>
                  answer(() => void items.set(name, value)),
                removeItem: (name) => answer(() => void items.delete(name)),
              }),
              jsonCodec(),
            )!,
            ...options,
          });
          ends.push(api.destroy);
          return api;
        };
        return { ...store, items, attach };
      };
      const saved = (items: Map<string, string>) =>
        JSON.parse(items.get("app")!);

      for (const [when, ms] of [
        ["while it loads", 2],
        ["later", 30],
      ] as const)
        it(`stays when something else changes ${when}, ${where}`, async () => {
          const { items, attach, set } = open(OLD);
          const api = attach();
          await wait(ms);
          set({ isMobile: true });
          await wait(20);
          await api.flush();
          expect(items.get("app")).toBe(OLD);
          // The app adds `migrate` a day later.
          api.destroy();
          const next = open(items.get("app"));
          next.attach({ migrate: (old) => old });
          await wait(20);
          expect(next.get().books).toEqual(["a", "b"]);
        });

      it(`is replaced by a change of what is saved, ${where}`, async () => {
        for (const ms of [2, 30]) {
          const { items, attach, set } = open(OLD);
          const api = attach();
          await wait(ms);
          set({ books: ["c"] });
          await wait(20);
          expect(await api.flush()).toBe(true);
          expect(saved(items)).toMatchObject({
            version: 1,
            state: { books: ["c"] },
          });
        }
      });

      // Nobody can say what it was: the store isn't read in the call, or an effect that
      // attaches it would run again with each change. In doubt, it is saved.
      it(`is replaced by a change of anything in the same moment as the attach, as the guide says, ${where}`, async () => {
        for (const change of [{ isMobile: true }, { books: ["c"] }]) {
          const { items, attach, set } = open(OLD);
          const api = attach();
          set(change);
          await wait(20);
          expect(await api.flush()).toBe(true);
          expect(saved(items)).toMatchObject({
            version: 1,
            state: { books: change.books ?? [] },
          });
        }
      });
    }
});
