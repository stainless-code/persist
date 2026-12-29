import { observable } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy } from "valtio/vanilla";
import { beforeEach, describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistObservable } from "../src/adapters/sources/mobx";
import { persistStore as persistPinia } from "../src/adapters/sources/pinia";
import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import { createPersistRegistry, createStorage, jsonCodec } from "../src/core";
import type { PersistOptions, StateStorage } from "../src/core";

interface Cart {
  user: string;
  items: string[];
}
const fresh = (): Cart => ({ items: [], user: "" });
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));
const saved = (name: string) => {
  const raw = localStorage.getItem(name);
  return raw ? JSON.parse(raw).state : undefined;
};

const STORES = {
  "a MobX object": () => {
    const state = observable(fresh());
    return {
      change: (fields: Partial<Cart>) => void Object.assign(state, fields),
      persist: (options: PersistOptions<Cart>) =>
        persistObservable(state, options),
    };
  },
  Pinia: () => {
    const store = defineStore("cart", { state: fresh })(createPinia());
    return {
      change: (fields: Partial<Cart>) => void Object.assign(store, fields),
      persist: (options: PersistOptions<Cart>) => persistPinia(store, options),
    };
  },
  Valtio: () => {
    const state = proxy(fresh());
    return {
      change: (fields: Partial<Cart>) => void Object.assign(state, fields),
      persist: (options: PersistOptions<Cart>) => persistProxy(state, options),
    };
  },
  Zustand: () => {
    const store = createStore(fresh);
    return {
      change: (fields: Partial<Cart>) => store.setState(fields),
      persist: (options: PersistOptions<Cart>) =>
        persistZustand(store, options),
    };
  },
};

const slow = (ms: number): StateStorage => {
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

beforeEach(() => localStorage.clear());

describe.each(Object.entries(STORES))("clearing %s", (_, make) => {
  describe.each([
    ["at once", undefined, undefined],
    ["at once, throttled", undefined, 10],
    ["later", 3, undefined],
    ["later, throttled", 3, 10],
  ] as const)("in a storage that answers %s", (__, ms, throttleMs) => {
    const open = async () => {
      const registry = createPersistRegistry();
      const { change, persist } = make();
      const api = persist({
        name: "cart",
        registry,
        storage: createStorage(
          () => (ms ? slow(ms) : localStorage),
          jsonCodec(),
        ),
        throttleMs,
      });
      await settle(10);
      change({ items: ["ada's"] });
      await settle(30);
      expect(saved("cart").items).toEqual(["ada's"]);
      return { api, change, clearAll: registry.clearAll };
    };

    it("takes a change right before it along", async () => {
      for (const how of ["clearAll", "clearStorage"] as const) {
        const { api, change, clearAll } = await open();
        change({ user: "bye" });
        await (how === "clearAll" ? clearAll() : api.clearStorage());
        await settle(30);
        expect(saved("cart")).toBeUndefined();
        expect(api.getSaveStatus()).toBe("saved");
        api.destroy();
      }
    });

    it("saves the next change again, also one right after it", async () => {
      for (const isLater of [false, true]) {
        const { api, change } = await open();
        change({ user: "bye" });
        void api.clearStorage();
        if (isLater) await settle(30);
        change({ user: "hello" });
        await settle(40);
        expect(saved("cart")).toEqual({ items: ["ada's"], user: "hello" });
        api.destroy();
      }
    });

    it("leaves the next name alone, and gives it nothing of what was cleared", async () => {
      localStorage.setItem("bea", '{"state":{"items":["bea\'s"]},"version":0}');
      const { api, change, clearAll } = await open();
      change({ user: "bye" });
      void clearAll();
      api.setOptions({ name: "bea" });
      await api.rehydrate();
      await settle(30);
      expect(saved("cart")).toBeUndefined();
      expect(saved("bea").items).toEqual(["bea's"]);
      api.destroy();
    });
  });
});
