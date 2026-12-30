import { describe, expect, it } from "bun:test";

import { createPinia, defineStore, setActivePinia } from "pinia";
import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import {
  createJSONStorage,
  createPersistRegistry,
} from "../../core/persist-core";
import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { MemoryStorage } from "../../testing/memory-storage";
import { persistStore as persistPiniaStore } from "./pinia";
import { persistProxy } from "./valtio";
import { persistStore } from "./zustand";

interface State {
  list: string[];
}
type Options = PersistOptions<any, any>;
interface Store {
  get: () => string[];
  add: (item: string) => void;
  persist: (options: Options) => PersistApi<any, any>;
  /** Pinia tells it later, and can't say so at once. Its page says to wait for `flush()`. */
  hasToWait?: boolean;
}

const STORES: Record<string, () => Store> = {
  Zustand: () => {
    const store = createStore<State>(() => ({ list: [] }));
    return {
      get: () => store.getState().list,
      add: (item) => store.setState(({ list }) => ({ list: [...list, item] })),
      persist: (options) => persistStore(store, options),
    };
  },
  Valtio: () => {
    const state = proxy<State>({ list: [] });
    return {
      get: () => [...state.list],
      // Deep inside.
      add: (item) => void state.list.push(item),
      persist: (options) => persistProxy(state, options),
    };
  },
  Pinia: () => {
    setActivePinia(createPinia());
    const store = defineStore("same-moment", {
      state: (): State => ({ list: [] }),
    })();
    return {
      get: () => [...store.list],
      add: (item) => void store.list.push(item),
      persist: (options) => persistPiniaStore(store, options),
      hasToWait: true,
    };
  },
};
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

describe.each(Object.entries(STORES))(
  "in the same moment, with %s",
  (_, make) => {
    const open = (options: Partial<Options> = {}, saved?: string[]) => {
      const raw = new MemoryStorage();
      if (saved)
        raw.setItem(
          "app",
          JSON.stringify({ state: { list: saved }, version: 0 }),
        );
      const store = make();
      const registry = createPersistRegistry();
      const api = store.persist({
        name: "app",
        storage: createJSONStorage(() => raw),
        registry,
        ...options,
      });
      const has = (): string[] | null =>
        JSON.parse((raw.getItem("app") as string | null) ?? "null")?.state
          .list ?? null;
      return { ...store, api, registry, has };
    };

    for (const throttleMs of [undefined, 20]) {
      const how = throttleMs ? " and `throttleMs`" : "";

      it(`a change and then a clear saves nothing${how}`, async () => {
        for (const isAll of [true, false]) {
          const { api, add, get, registry, has, hasToWait } = open(
            { throttleMs },
            ["old"],
          );
          await wait();
          add("new");
          if (hasToWait) await api.flush();
          void (isAll ? registry.clearAll() : api.clearStorage());
          await wait(40);
          expect(has()).toBeNull();
          expect(get()).toEqual(["old", "new"]);
          add("later");
          await wait(40);
          expect(has()).toEqual(["old", "new", "later"]);
          api.destroy();
        }
      });

      it(`a change and then destroy() saves it${how}`, async () => {
        const { api, add, has, hasToWait } = open({ throttleMs }, ["old"]);
        await wait();
        add("new");
        if (hasToWait) await api.flush();
        api.destroy();
        expect(has()).toEqual(["old", "new"]);
        add("later");
        await wait(40);
        expect(has()).toEqual(["old", "new"]);
      });
    }

    for (const throttleMs of [undefined, 20])
      it(`a change and then a load keeps it, with \`throttleMs\` ${throttleMs}`, async () => {
        const { api, add, get, has, hasToWait } = open({ throttleMs }, ["old"]);
        await wait();
        add("new");
        if (hasToWait || throttleMs) await api.flush();
        await api.rehydrate();
        await wait(40);
        expect(get()).toEqual(["old", "new"]);
        expect(has()).toEqual(["old", "new"]);
        api.destroy();
      });

    it("a clear and then a change saves it", async () => {
      const { api, add, has } = open({}, ["old"]);
      await wait();
      add("new");
      void api.clearStorage();
      add("newer");
      await wait();
      expect(has()).toEqual(["old", "new", "newer"]);
      api.destroy();
    });

    it("a load and then a clear leaves nothing", async () => {
      const { api, has } = open({ skipHydration: true }, ["old"]);
      api.onFinishHydration(() => void api.clearStorage());
      await api.rehydrate();
      await wait();
      expect(has()).toBeNull();
      api.destroy();
    });

    it("destroy() writes nothing if nothing has changed", async () => {
      const { api, registry, has } = open({}, ["old"]);
      await wait();
      await registry.clearAll();
      await wait();
      api.destroy();
      await wait();
      expect(has()).toBeNull();
    });
  },
);
