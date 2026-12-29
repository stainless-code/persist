import { beforeEach, describe, expect, it } from "bun:test";

import { createPinia, defineStore, setActivePinia } from "pinia";
import { effectScope, markRaw, reactive, ref } from "vue";

import {
  createJSONStorage,
  createStorage,
  identityCodec,
} from "../../core/persist-core";
import type { StorageValue } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { MemoryStorage } from "../../testing/memory-storage";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { persistStore } from "./pinia";

describe("persistStore", () => {
  let memory: MemoryStorage;

  beforeEach(() => {
    setActivePinia(createPinia());
    memory = new MemoryStorage();
  });

  it("round-trips through persistSource (option store)", async () => {
    const useCountStore = defineStore("count", {
      state: () => ({ count: 0 }),
    });
    const store = useCountStore();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("count-store", {
      state: { count: 7 },
      version: 0,
    });

    const persist = persistStore(store, {
      name: "count-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.$state.count).toBe(7);

    store.$state = { ...store.$state, count: store.$state.count + 1 };
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("count-store");
    expect(stored?.state.count).toBe(8);

    setActivePinia(createPinia());
    const freshStore = useCountStore();
    const rehydrate = persistStore(freshStore, {
      name: "count-store",
      storage: jsonStorage,
    });
    await waitForHydration(rehydrate.hasHydrated);
    expect(freshStore.$state.count).toBe(8);
  });

  it("round-trips through persistSource (setup store)", async () => {
    const useSetupStore = defineStore("setup-count", () => {
      const count = ref(0);
      return { count };
    });
    const store = useSetupStore();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("setup-count-store", {
      state: { count: 3 },
      version: 0,
    });

    const persist = persistStore(store, {
      name: "setup-count-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.count).toBe(3);

    store.count = 4;
    await new Promise((resolve) => queueMicrotask(resolve));
    const stored = await jsonStorage.getItem("setup-count-store");
    expect(stored?.state.count).toBe(4);

    setActivePinia(createPinia());
    const freshStore = useSetupStore();
    const rehydrate = persistStore(freshStore, {
      name: "setup-count-store",
      storage: jsonStorage,
    });
    await waitForHydration(rehydrate.hasHydrated);
    expect(freshStore.count).toBe(4);
  });

  it("subscribe writes on state change after hydrate", async () => {
    const useCountStore = defineStore("subscribe-count", {
      state: () => ({ count: 0 }),
    });
    const store = useCountStore();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;

    const persist = persistStore(store, {
      name: "subscribe-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);

    store.count = 42;
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("subscribe-store");
    expect(stored?.state.count).toBe(42);
  });

  it("keeps writing after the Vue effectScope that called persistStore stops", async () => {
    const useCountStore = defineStore("detached-count", {
      state: () => ({ count: 0 }),
    });
    const store = useCountStore();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    const scope = effectScope();

    let hasHydrated!: () => boolean;
    scope.run(() => {
      const persist = persistStore(store, {
        name: "detached-store",
        storage: jsonStorage,
      });
      hasHydrated = persist.hasHydrated;
    });
    await waitForHydration(hasHydrated);
    scope.stop();

    store.count = 11;
    await new Promise((resolve) => queueMicrotask(resolve));
    const stored = await jsonStorage.getItem("detached-store");
    expect(stored?.state.count).toBe(11);
  });
});

describe("a storage that copies like IndexedDB", () => {
  const added = new Date(0);
  const start = () => ({
    count: 0,
    user: { name: "Ada", tags: ["a"] },
    items: [{ id: 1, added }],
    byId: new Map([["one", { done: false }]]),
    open: new Set(["one"]),
  });

  /** Keeps what `structuredClone` makes of it, as IndexedDB does. */
  function cloning<S>() {
    const saved = new Map<string, StorageValue<S>>();
    const storage = createStorage<S, StorageValue<S>>(
      () => ({
        getItem: (name) => saved.get(name) ?? null,
        setItem: (name, value) => void saved.set(name, structuredClone(value)),
        removeItem: (name) => void saved.delete(name),
      }),
      identityCodec<S>(),
    )!;
    return { saved, storage };
  }

  const stores = {
    "option store": () => defineStore("copied", { state: start })(),
    "setup store": () =>
      defineStore("copied", () => {
        const { count, user, items, byId, open } = start();
        return {
          count: ref(count),
          user: reactive(user),
          items: ref(items),
          byId: ref(byId),
          open: ref(open),
        };
      })(),
  };

  beforeEach(() => {
    setActivePinia(createPinia());
  });

  it.each(Object.keys(stores) as (keyof typeof stores)[])(
    "saves and loads everything, %s",
    async (kind) => {
      const { saved, storage } = cloning<ReturnType<typeof start>>();
      const errors: unknown[] = [];
      const options = {
        name: "copied",
        storage,
        onError: (error: unknown) => void errors.push(error),
      };
      const store = stores[kind]();
      await waitForHydration(persistStore(store, options).hasHydrated);

      store.count = 1;
      store.user.tags.push("b");
      // Spreading a reactive list puts reactive entries into a plain one.
      store.items = [...store.items, { id: 2, added }];
      store.byId.get("one")!.done = true;
      store.open.add("two");
      await new Promise((resolve) => setTimeout(resolve));

      const expected = {
        count: 1,
        user: { name: "Ada", tags: ["a", "b"] },
        items: [
          { id: 1, added },
          { id: 2, added },
        ],
        byId: new Map([["one", { done: true }]]),
        open: new Set(["one", "two"]),
      };
      expect(errors).toEqual([]);
      expect(saved.get("copied")?.state).toEqual(expected);

      setActivePinia(createPinia());
      const later = stores[kind]();
      await waitForHydration(persistStore(later, options).hasHydrated);
      expect(errors).toEqual([]);
      // Save it once more: it can only be equal if everything was loaded.
      saved.clear();
      later.count = 2;
      await new Promise((resolve) => setTimeout(resolve));
      expect(errors).toEqual([]);
      expect(saved.get("copied")?.state).toEqual({ ...expected, count: 2 });
    },
  );

  it("saves a state that refers to itself", async () => {
    interface Node {
      name: string;
      self?: Node;
    }
    const { saved, storage } = cloning<{ node: Node }>();
    const store = defineStore("circular", {
      state: (): { node: Node } => ({ node: { name: "a" } }),
    })();
    const persist = persistStore(store, { name: "circular", storage });
    await waitForHydration(persist.hasHydrated);
    store.node.self = store.node;
    await new Promise((resolve) => setTimeout(resolve));
    const node = saved.get("circular")?.state.node;
    expect(node?.name).toBe("a");
    expect(node?.self).toBe(node!);
  });

  it("keeps a field that isn't saved the same object while it loads", async () => {
    const { saved, storage } = cloning<{ theme: string }>();
    saved.set("part", { state: { theme: "dark" }, version: 0 });
    const store = defineStore("part", {
      state: () => ({ theme: "light", user: { name: "Ada" } }),
    })();
    const user = store.user;
    const persist = persistStore(store, {
      name: "part",
      storage,
      partialize: ({ theme }) => ({ theme }),
    });
    await waitForHydration(persist.hasHydrated);
    expect(store.theme).toBe("dark");
    expect(store.user).toBe(user);
    user.name = "Grace";
    expect(store.user.name).toBe("Grace");
  });

  it("hands on an object of your own class as it is", async () => {
    class Money {
      constructor(readonly cents: number) {}
    }
    const price = markRaw(new Money(100));
    const seen: unknown[] = [];
    const store = defineStore("own-class", { state: () => ({ price }) })();
    const persist = persistStore(store, {
      name: "own-class",
      storage: createJSONStorage<{ cents: number }>(() => new MemoryStorage())!,
      partialize: (state) => {
        seen.push(state.price);
        return { cents: state.price.cents };
      },
    });
    await waitForHydration(persist.hasHydrated);
    store.$patch({});
    expect(seen.length).toBeGreaterThan(0);
    expect(seen.every((one) => one === price)).toBe(true);
  });
});

describe("pinia dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./pinia.ts", import.meta.url));
});
