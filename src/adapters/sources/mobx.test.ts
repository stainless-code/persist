import { beforeEach, describe, expect, it } from "bun:test";

import { makeAutoObservable, observable } from "mobx";

import { createJSONStorage } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { MemoryStorage } from "../../testing/memory-storage";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { persistObservable } from "./mobx";

class RootStore {
  user = "Ada";
  prefs = new PrefsStore(this);

  constructor() {
    makeAutoObservable(this, { prefs: false });
  }

  greet() {
    return `Hello ${this.user}`;
  }
}

class PrefsStore {
  theme = "light";
  recent = ["a"];

  constructor(readonly root: RootStore) {
    makeAutoObservable(this, { root: false });
  }
}

describe("persistObservable", () => {
  let memory: MemoryStorage;

  beforeEach(() => {
    memory = new MemoryStorage();
  });

  it("round-trips through persistSource", async () => {
    const state = observable({ count: 0 });
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("count-observable", {
      state: { count: 7 },
      version: 0,
    });

    const persist = persistObservable(state, {
      name: "count-observable",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(state.count).toBe(7);

    Object.assign(state, { count: state.count + 1 });
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("count-observable");
    expect(stored?.state.count).toBe(8);

    const freshState = observable({ count: 0 });
    const rehydrate = persistObservable(freshState, {
      name: "count-observable",
      storage: jsonStorage,
    });
    await waitForHydration(rehydrate.hasHydrated);
    expect(freshState.count).toBe(8);
  });

  it("subscribe fires on setState", async () => {
    const state = observable({ count: 0 });
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;

    const persist = persistObservable(state, {
      name: "subscribe-observable",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);

    Object.assign(state, { count: 42 });
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("subscribe-observable");
    expect(stored?.state.count).toBe(42);
  });

  it("keeps a field that isn't saved the same object while it loads", async () => {
    memory.setItem(
      "prefs",
      JSON.stringify({ state: { theme: "dark" }, version: 0 }),
    );
    const root = new RootStore();
    const { prefs } = root;
    const { recent } = prefs;
    const persist = persistObservable(prefs, {
      name: "prefs",
      storage: createJSONStorage<{ theme: string }>(() => memory)!,
      partialize: ({ theme }) => ({ theme }),
    });
    await waitForHydration(persist.hasHydrated);
    expect(prefs.theme).toBe("dark");
    expect(prefs.recent).toBe(recent);
    expect(prefs.root).toBe(root);
    expect(prefs.root.greet()).toBe("Hello Ada");

    prefs.theme = "blue";
    await new Promise((resolve) => queueMicrotask(resolve));
    expect(JSON.parse(memory.getItem("prefs")!).state).toEqual({
      theme: "blue",
    });
  });
});

describe("mobx dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./mobx.ts", import.meta.url));
});
