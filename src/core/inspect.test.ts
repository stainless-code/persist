import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import { waitForHydration } from "../testing/wait-for-hydration";
import { createJSONStorage, persistSource } from "./persist-core";
import type { InspectHub } from "./persist-core";

const KEY = Symbol.for("@stainless-code/persist/inspect/1");
const world = globalThis as { [key: symbol]: unknown; document?: unknown };
const hub = () => world[KEY] as InspectHub | undefined;
const stores = () => [...hub()!.stores].map((entry) => entry.deref()!);
const heard = () => hub()?.log.map(({ name, what }) => `${name} ${what}`);

const environment = process.env.NODE_ENV;
const setUp = (nodeEnv: string | undefined, hasDocument: boolean) => {
  process.env.NODE_ENV = nodeEnv;
  if (hasDocument) world.document = {};
};

describe("what the devtools see", () => {
  let memory: MemoryStorage;
  const save = (name = "cart", more = {}) => {
    const source = createMockSource({ count: 0 });
    const storage = createJSONStorage<{ count: number }>(() => memory);
    const api = persistSource(source, { name, storage, ...more });
    return { source, api };
  };

  beforeEach(() => {
    memory = new MemoryStorage();
    delete world[KEY];
  });
  afterEach(() => {
    process.env.NODE_ENV = environment;
    delete world.document;
    delete world[KEY];
  });

  it("is nothing in production, in tests, or on a server", () => {
    for (const [nodeEnv, hasDocument] of [
      ["production", true],
      ["test", true],
      ["development", false],
    ] as const) {
      setUp(nodeEnv, hasDocument);
      save();
      expect(hub()).toBeUndefined();
      delete world.document;
    }
  });

  it("is every store, with what happened from the first load on", async () => {
    setUp("development", true);
    const { source, api } = save();
    await waitForHydration(api.hasHydrated);
    source.setState(() => ({ count: 1 }));
    source.setState(() => ({ count: 2 }));
    await api.clearStorage();
    expect(heard()).toEqual(["cart empty", "cart saved", "cart cleared"]);
    expect(hub()?.log[1]?.times).toBe(2);
    const [store] = stores();
    expect(store?.initial).toEqual({ count: 0 });
    expect(store?.source).toBe(source);

    api.destroy();
    expect(hub()?.stores.size).toBe(0);
  });

  it("says whether something was loaded or was too old", async () => {
    setUp("development", true);
    const first = save();
    await waitForHydration(first.api.hasHydrated);
    first.source.setState(() => ({ count: 1 }));
    await waitForHydration(save("cart").api.hasHydrated);
    await waitForHydration(save("cart", { maxAge: -1 }).api.hasHydrated);
    expect(heard()?.slice(-2)).toEqual(["cart loaded", "cart expired"]);
  });

  it("is the error too, and `save` tries again", async () => {
    setUp("development", true);
    const errors: unknown[] = [];
    const { source, api } = save("cart", {
      onError: (error: unknown) => errors.push(error),
    });
    await waitForHydration(api.hasHydrated);
    const { setItem } = memory;
    const full = new Error("full");
    memory.setItem = () => {
      throw full;
    };
    source.setState(() => ({ count: 1 }));
    expect(api.getSaveStatus()).toBe("failed");
    expect(hub()?.log.at(-1)).toMatchObject({ what: "write", error: full });
    expect(errors).toEqual([full]);

    memory.setItem = setItem;
    const [store] = stores();
    store?.save();
    expect(api.getSaveStatus()).toBe("saved");
    expect(JSON.parse(memory.getItem("cart")!).state).toEqual({ count: 1 });
  });

  it("is a store without a storage too", () => {
    setUp("development", true);
    const source = createMockSource({ count: 0 });
    const api = persistSource(source, {
      name: "blocked",
      storage: undefined,
      onError() {},
    });
    const [store] = stores();
    expect(store?.getStorage()).toBeUndefined();
    expect(store?.api.getSaveStatus()).toBe("failed");
    api.destroy();
    expect(hub()?.stores.size).toBe(0);
  });

  it("tells plain JavaScript that `onRehydrateStorage` is gone", () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const options = {
      name: "cart",
      storage: createJSONStorage<{ count: number }>(() => new MemoryStorage()),
    };
    const old = { ...options, onRehydrateStorage() {} };
    setUp("production", true);
    persistSource(createMockSource({ count: 0 }), old);
    setUp("development", false);
    persistSource(createMockSource({ count: 0 }), options);
    expect(warn).not.toHaveBeenCalled();
    persistSource(createMockSource({ count: 0 }), old);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).toContain("onFinishHydration");
    warn.mockRestore();
  });

  it("lets the devtools swap the storage, and nobody else", () => {
    setUp("development", true);
    const { api } = save();
    const other = createJSONStorage<{ count: number }>(
      () => new MemoryStorage(),
    )!;
    const [store] = stores();
    const swap = { storage: other } as object;
    expect(() => api.setOptions(swap)).toThrow("`storage`");
    store!.api.setOptions(swap);
    expect(store?.getStorage()).toBe(other);
  });

  it("has no start when something changes before it is sure", async () => {
    setUp("development", true);
    const settle = () => new Promise((resolve) => setTimeout(resolve, 1));
    const { source } = save();
    source.setState(() => ({ count: 1 }));
    await settle();
    expect(stores()[0]?.initial).toBeUndefined();

    // A store that tells it a moment later, as Valtio and Vue do.
    delete world[KEY];
    const late = createMockSource({ count: 0 });
    const { subscribe } = late;
    late.subscribe = (listener) =>
      subscribe(() => queueMicrotask(() => listener()));
    const storage = createJSONStorage<{ count: number }>(() => memory);
    persistSource(late, { name: "late", storage });
    late.setState(() => ({ count: 1 }));
    await settle();
    expect(stores()[0]?.initial).toBeUndefined();
  });

  it("is a store that can’t be read, too", async () => {
    setUp("development", true);
    const source = createMockSource({ count: 0 });
    source.getState = () => {
      throw new Error("not ready");
    };
    const storage = createJSONStorage<{ count: number }>(() => memory);
    persistSource(source, { name: "cart", storage, onError() {} });
    await new Promise((resolve) => setTimeout(resolve, 1));
    expect(stores()).toHaveLength(1);
  });

  it("has a start that doesn’t change with a state that changes in place", async () => {
    setUp("development", true);
    const state = {
      items: [{ count: 0 }],
      since: new Date(0),
      tags: new Set(["a"]),
      sizes: new Map([["m", { left: 1 }]]),
      empty: new Array<number>(3),
    };
    persistSource(createMockSource(state), {
      name: "live",
      storage: createJSONStorage<typeof state>(() => memory),
    });
    // It is read right after the call, and a store that changes in place tells it.
    await null;
    state.items[0]!.count = 5;
    state.since.setTime(99);
    state.tags.add("b");
    state.sizes.get("m")!.left = 0;
    await null; // Sure now.
    expect(stores()[0]?.initial).toEqual({
      items: [{ count: 0 }],
      since: new Date(0),
      tags: new Set(["a"]),
      sizes: new Map([["m", { left: 1 }]]),
      empty: new Array(3),
    });
  });

  it("says that an entry was deleted only once it is", async () => {
    setUp("development", true);
    const { api } = save();
    await waitForHydration(api.hasHydrated);
    memory.removeItem = () => {
      throw new Error("denied");
    };
    expect(() => api.clearStorage()).toThrow("denied");
    expect(heard()).toEqual(["cart empty"]);
    memory.removeItem = (() => Promise.reject(new Error("later"))) as never;
    await expect(api.clearStorage()).rejects.toThrow("later");
    expect(heard()).toEqual(["cart empty"]);
    memory.removeItem = (() => Promise.resolve()) as never;
    await api.clearStorage();
    expect(heard()).toEqual(["cart empty", "cart cleared"]);
  });

  it("doesn’t keep a store that the app has let go of", async () => {
    setUp("development", true);
    for (let index = 0; index < 50; index++) save(`page:${index}`);
    await new Promise((resolve) => setTimeout(resolve, 10));
    Bun.gc(true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    Bun.gc(true);
    const alive = [...hub()!.stores].filter((entry) => entry.deref());
    expect(alive.length).toBeLessThan(25);
  });

  it("keeps only the latest events", async () => {
    setUp("development", true);
    const one = save("one");
    const two = save("two");
    await waitForHydration(two.api.hasHydrated);
    for (let count = 0; count < 150; count++) {
      one.source.setState(() => ({ count }));
      two.source.setState(() => ({ count }));
    }
    expect(hub()?.log).toHaveLength(200);
  });
});
