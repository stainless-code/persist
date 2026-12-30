import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { createPinia, defineStore, setActivePinia } from "pinia";
import { effectScope, reactive, ref, toRaw, watchEffect } from "vue";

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
    bare: Object.assign(Object.create(null) as object, { deep: { n: 1 } }),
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
        const { count, user, items, byId, open, bare } = start();
        return {
          count: ref(count),
          user: reactive(user),
          items: ref(items),
          byId: ref(byId),
          open: ref(open),
          bare: ref(bare),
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
        bare: { deep: { n: 1 } },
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

  it("saves the value of a `ref` in a list", async () => {
    const { saved, storage } = cloning<{ list: unknown[] }>();
    const store = defineStore("refs", {
      state: () => ({ list: [] as unknown[] }),
    })();
    const persist = persistStore(store, { name: "refs", storage });
    await waitForHydration(persist.hasHydrated);
    store.list = [ref(1), { inner: ref("a") }];
    await new Promise((resolve) => setTimeout(resolve));
    expect(saved.get("refs")?.state).toEqual({ list: [1, { inner: "a" }] });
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
});

describe("what an app had before it could use IndexedDB", () => {
  beforeEach(() => {
    setActivePinia(createPinia());
  });

  /** What JSON makes of it after a change. */
  async function savedAsJson(value: object, change: (value: never) => void) {
    const memory = new MemoryStorage();
    const store = defineStore("json", { state: () => ({ value }) })();
    const errors: unknown[] = [];
    const persist = persistStore(store, {
      name: "json",
      storage: createJSONStorage(() => memory)!,
      onError: (error) => void errors.push(error),
    });
    await waitForHydration(persist.hasHydrated);
    change(store.value as never);
    await new Promise((resolve) => setTimeout(resolve));
    expect(errors).toEqual([]);
    return JSON.parse(memory.getItem("json")!).state.value;
  }

  it("saves an object of a class with a `ref` in it", async () => {
    class Todo {
      done = ref(false);
      title = "Tea";
    }
    const saved = await savedAsJson([new Todo()], (list: Todo[]) => {
      list[0]!.done = true as never;
    });
    expect(saved).toEqual([{ done: true, title: "Tea" }]);
  });

  it("asks a list or a map with a `toJSON` of its own", async () => {
    class Registry extends Map<string, number> {
      toJSON() {
        return [...this];
      }
    }
    const saved = await savedAsJson(
      new Registry([["a", 1]]),
      (map: Registry) => void map.set("b", 2),
    );
    expect(saved).toEqual([
      ["a", 1],
      ["b", 2],
    ]);
  });

  it("asks an object or a list with a `toJSON` that reads a hidden part", async () => {
    const id = Symbol("id");
    const saved = await savedAsJson(
      {
        item: {
          [id]: 7,
          toJSON() {
            return { id: this[id] };
          },
        },
        list: Object.assign([1, 2], { toJSON: () => "1,2" }),
      },
      (value: { more?: number }) => void (value.more = 1),
    );
    expect(saved).toEqual({ item: { id: 7 }, list: "1,2", more: 1 });
  });

  it("keeps a key named `__proto__`", async () => {
    const saved = await savedAsJson(
      JSON.parse('{"__proto__":7}'),
      (value: Record<string, number>) => void (value.bob = 1),
    );
    expect(JSON.stringify(saved)).toBe('{"__proto__":7,"bob":1}');
  });

  it("gives `skipPersist` what `partialize` returned", async () => {
    const empty = { q: "" };
    const store = defineStore("skip", {
      state: () => ({ form: { q: "a" } }),
    })();
    const memory = new MemoryStorage();
    const persist = persistStore(store, {
      name: "skip",
      storage: createJSONStorage<{ form: { q: string } }>(() => memory)!,
      skipPersist: (state) => toRaw(state.form) === empty,
    });
    await waitForHydration(persist.hasHydrated);
    store.form.q = "b";
    await new Promise((resolve) => setTimeout(resolve));
    expect(memory.getItem("skip")).not.toBeNull();
    store.form = empty;
    await new Promise((resolve) => setTimeout(resolve));
    expect(memory.getItem("skip")).toBeNull();
  });

  it("gives `partialize` and the listeners the live state", async () => {
    const store = defineStore("live", {
      state: () => ({ todos: [{ id: 1 }, { id: 2 }], draft: 1, ready: false }),
    })();
    const memory = new MemoryStorage();
    const persist = persistStore(store, {
      name: "live",
      storage: createJSONStorage<{ todos: { id: number }[] }>(() => memory)!,
      partialize: (state) => ({
        todos: state.todos.filter((todo) => todo !== store.todos[store.draft]),
      }),
    });
    persist.onFinishHydration((state) => {
      state.ready = true;
    });
    await waitForHydration(persist.hasHydrated);
    expect(store.ready).toBe(true);
    store.todos.push({ id: 3 });
    await new Promise((resolve) => setTimeout(resolve));
    expect(JSON.parse(memory.getItem("live")!).state).toEqual({
      todos: [{ id: 1 }, { id: 3 }],
    });
  });
});

/** What an app does with it: attach once a user is there, clear when nobody is. */
describe.each(["production", "development"])(
  "in a Vue effect, in %s",
  (mode) => {
    const world = globalThis as { document?: unknown };
    const { NODE_ENV } = process.env;
    beforeEach(() => {
      process.env.NODE_ENV = mode;
      world.document = {};
    });
    afterEach(() => {
      process.env.NODE_ENV = NODE_ENV;
      delete world.document;
    });
    const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

    for (const call of ["persistStore", "clearStorage"] as const) {
      it(`\`${call}\` doesn’t make it run again with each change`, async () => {
        setActivePinia(createPinia());
        const memory = new MemoryStorage();
        const store = defineStore("app", { state: () => ({ count: 0 }) })();
        const options = {
          name: "app",
          storage: createJSONStorage(() => memory),
        };
        const saved = call === "clearStorage" && persistStore(store, options);
        await settle();
        let runs = 0;
        const stop = watchEffect(() => {
          if (++runs > 9) return; // Or it would never end.
          if (saved) void saved.clearStorage();
          else persistStore(store, options);
        });
        await settle();
        for (let i = 0; i < 3; i++) {
          store.count++;
          await settle();
        }
        expect(runs).toBe(1);
        expect(memory.getItem("app")).toContain('"count":3');
        stop();
      });
    }
  },
);

describe("persistStore timing", () => {
  it("a change then clearStorage() leaves nothing saved", async () => {
    setActivePinia(createPinia());
    const memory = new MemoryStorage();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    const store = defineStore("timing-clear", {
      state: () => ({ count: 0 }),
    })();
    const saved = persistStore(store, {
      name: "timing-clear",
      storage: jsonStorage,
    });
    await waitForHydration(saved.hasHydrated);

    store.count = 5;
    saved.clearStorage();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(await jsonStorage.getItem("timing-clear")).toBeNull();
  });

  it("a change then destroy() still saves the change", async () => {
    setActivePinia(createPinia());
    const memory = new MemoryStorage();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    const store = defineStore("timing-destroy", {
      state: () => ({ count: 0 }),
    })();
    const saved = persistStore(store, {
      name: "timing-destroy",
      storage: jsonStorage,
    });
    await waitForHydration(saved.hasHydrated);

    store.count = 7;
    saved.destroy();
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect((await jsonStorage.getItem("timing-destroy"))?.state.count).toBe(7);
  });

  it("clearStorage() in onFinishHydration keeps the old entry gone", async () => {
    setActivePinia(createPinia());
    const memory = new MemoryStorage();
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("timing-finish", {
      state: { count: 9 },
      version: 0,
    });
    const store = defineStore("timing-finish", {
      state: () => ({ count: 0 }),
    })();
    const saved = persistStore(store, {
      name: "timing-finish",
      storage: jsonStorage,
    });
    saved.onFinishHydration(() => {
      saved.clearStorage();
    });
    await waitForHydration(saved.hasHydrated);
    await new Promise((resolve) => setTimeout(resolve, 10));

    expect(await jsonStorage.getItem("timing-finish")).toBeNull();
  });
});

describe("pinia dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./pinia.ts", import.meta.url));
});
