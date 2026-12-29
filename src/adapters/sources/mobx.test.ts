import { beforeEach, describe, expect, it, spyOn } from "bun:test";

import {
  autorun,
  configure,
  makeAutoObservable,
  observable,
  runInAction,
  toJS,
} from "mobx";

import {
  createJSONStorage,
  createStorage,
  identityCodec,
} from "../../core/persist-core";
import type { StorageValue } from "../../core/persist-core";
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

describe("a merge of the app's own", () => {
  const load = async (merge: (saved: unknown, current: State) => State) => {
    const memory = new MemoryStorage();
    memory.setItem(
      "own",
      JSON.stringify({ state: { user: { name: "Grace" } }, version: 0 }),
    );
    const state = observable<State>({ user: { name: "Ada", age: 36 }, n: 1 });
    const persist = persistObservable(state, {
      name: "own",
      storage: createJSONStorage<State>(() => memory)!,
      merge,
    });
    await waitForHydration(persist.hasHydrated);
    return toJS(state);
  };
  interface State {
    user: { name: string; age: number };
    n: number;
  }
  const loaded = { user: { name: "Grace", age: 36 }, n: 1 };

  it("gets plain data that can be cloned", async () => {
    const state = await load((saved, current) => {
      const copy = structuredClone(current);
      Object.assign(copy.user, (saved as State).user);
      return copy;
    });
    expect(state).toEqual(loaded);
  });

  it("may use one object in two places", async () => {
    const memory = new MemoryStorage();
    memory.setItem("two", JSON.stringify({ state: { n: 1 }, version: 0 }));
    const state = observable({ pair: { a: { n: 1 }, b: { n: 2 } } });
    const persist = persistObservable(state, {
      name: "two",
      storage: createJSONStorage<{ n: number }>(() => memory)!,
      partialize: ({ pair }) => pair.a,
      merge: (saved) => {
        const both = saved as { n: number };
        return { pair: { a: both, b: both } };
      },
    });
    await waitForHydration(persist.hasHydrated);
    expect(toJS(state)).toEqual({ pair: { a: { n: 1 }, b: { n: 1 } } });
  });

  it("may change what it gets in place", async () => {
    const state = await load((saved, current) => {
      Object.assign(current.user, (saved as State).user);
      return current;
    });
    expect(state).toEqual(loaded);
  });
});

it("loads a value that only looks the same as the one there", async () => {
  class Secret {
    #text: string;
    constructor(text: string) {
      this.#text = text;
    }
    read() {
      return this.#text;
    }
  }
  interface State {
    secret: Secret;
    file: Blob;
    byId: Map<string, Secret>;
  }
  const make = (text: string): State => ({
    secret: new Secret(text),
    file: new Blob([text]),
    byId: new Map([["one", new Secret(text)]]),
  });
  const saved = make("saved");
  const state = observable<State>(make("start"));
  const persist = persistObservable(state, {
    name: "alike",
    storage: createStorage<State, StorageValue<State>>(
      () => ({
        getItem: () => ({ state: saved, version: 0 }),
        setItem: () => {},
        removeItem: () => {},
      }),
      identityCodec<State>(),
    )!,
  });
  await waitForHydration(persist.hasHydrated);
  expect(state.secret.read()).toBe("saved");
  expect(await state.file.text()).toBe("saved");
  expect(state.byId.get("one")!.read()).toBe("saved");
});

it("loads in an action, so that strict mode doesn't complain", async () => {
  const warn = spyOn(console, "warn").mockImplementation(() => {});
  configure({ enforceActions: "always" });
  try {
    const memory = new MemoryStorage();
    memory.setItem("strict", JSON.stringify({ state: { n: 2 }, version: 0 }));
    const state = observable({ n: 1 });
    const stop = autorun(() => void state.n);
    const persist = persistObservable(state, {
      name: "strict",
      storage: createJSONStorage<{ n: number }>(() => memory)!,
    });
    await waitForHydration(persist.hasHydrated);
    stop();
    expect(state.n).toBe(2);
    expect(warn).not.toHaveBeenCalled();
  } finally {
    configure({ enforceActions: "observed" });
    warn.mockRestore();
  }
});

it("stops watching when it is destroyed", async () => {
  const state = observable({ count: 0 });
  const memory = new MemoryStorage();
  const setItem = spyOn(memory, "setItem");
  const persist = persistObservable(state, {
    name: "watched",
    storage: createJSONStorage<{ count: number }>(() => memory)!,
  });
  await waitForHydration(persist.hasHydrated);
  setItem.mockClear();
  runInAction(() => void state.count++);
  await new Promise((resolve) => queueMicrotask(resolve));
  expect(setItem).toHaveBeenCalledTimes(1);
  persist.destroy();
  runInAction(() => void state.count++);
  await new Promise((resolve) => queueMicrotask(resolve));
  expect(setItem).toHaveBeenCalledTimes(1);
});

describe("mobx dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./mobx.ts", import.meta.url));
});
