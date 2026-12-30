import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { Store } from "@tanstack/store";
import fc from "fast-check";
import { observable, runInAction, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import { createEncryptedStorage } from "../adapters/backends/encrypted";
import { persistObservable } from "../adapters/sources/mobx";
import { persistStore as persistPinia } from "../adapters/sources/pinia";
import { persistStore as persistTanStack } from "../adapters/sources/tanstack-store";
import { persistProxy } from "../adapters/sources/valtio";
import { persistStore } from "../adapters/sources/zustand";
import { until } from "../testing/until";
import { createJSONStorage, createStorage, jsonCodec } from "./persist-core";
import type { PersistApi, PersistOptions, StateStorage } from "./persist-core";

interface State {
  theme: string;
  notes: string[];
  /** Isn't saved. */
  menu: boolean;
}
type Saved = Pick<State, "theme" | "notes">;
const initial: State = { theme: "light", notes: [], menu: false };
const theirs: Saved = { theme: "light", notes: ["mine"] };
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

/** Its next `failing` reads fail. */
const createDisk = (isSlow: boolean, text?: string) => {
  const items = new Map<string, string>();
  if (text !== undefined) items.set("app", text);
  const disk = {
    failing: 0,
    reads: 0,
    items,
    state: (): Saved | undefined =>
      items.has("app") ? JSON.parse(items.get("app")!).state : undefined,
    raw: undefined as unknown as StateStorage,
  };
  const answer = <T>(work: () => T): T | Promise<T> =>
    isSlow ? wait(2).then(work) : work();
  disk.raw = {
    getItem: (name) => {
      disk.reads++;
      const isFailing = disk.failing > 0 && disk.failing--;
      return answer(() => {
        if (isFailing) throw new Error("the read failed");
        return items.get(name) ?? null;
      });
    },
    setItem: (name, value) => answer(() => void items.set(name, value)),
    removeItem: (name) => answer(() => void items.delete(name)),
  };
  return disk;
};
const entry = (state: object = theirs) =>
  JSON.stringify({ state, version: 0, timestamp: Date.now() });

const open = (
  raw: StateStorage,
  options: Partial<PersistOptions<State, Saved>> = {},
) => {
  const heard: string[] = [];
  const store = createStore(() => initial);
  const api = persistStore(store, {
    name: "app",
    storage: createJSONStorage<Saved>(() => raw),
    partialize: ({ theme, notes }) => ({ theme, notes }),
    onError: (_, { phase }) => heard.push(phase),
    ...options,
  });
  ends.push(api.destroy);
  return { store, api, heard };
};

for (const isSlow of [true, false])
  for (const throttleMs of [undefined, 20])
    describe(`after a load that failed, with a storage that answers ${isSlow ? "later" : "at once"} and \`throttleMs\` ${throttleMs}`, () => {
      const start = async (failing: number, text?: string) => {
        const disk = createDisk(isSlow, text);
        disk.failing = failing;
        const tab = open(disk.raw, { throttleMs });
        await until(tab.api.hasHydrated);
        expect(tab.heard).toEqual(["hydrate"]);
        expect(disk.reads).toBe(1);
        return { disk, ...tab };
      };

      it("reads again before it saves, and what is saved wins", async () => {
        const { disk, store, api, heard } = await start(1, entry());
        store.setState({ notes: ["new"] });
        expect(await api.flush()).toBe(true);
        expect(store.getState()).toEqual({ ...initial, ...theirs });
        expect(disk.state()).toEqual(theirs);
        expect(heard).toEqual(["hydrate"]);
        // From here on, all is as after any load.
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()).toEqual({ ...theirs, theme: "dark" });
      });

      it("keeps the page as it is meanwhile, whatever comes of it", async () => {
        for (const [failing, text] of [
          [1, entry()],
          [1, undefined],
          [2, entry()],
        ] as const) {
          const { disk, store, api } = await start(failing, text);
          const told: string[] = [];
          api.onHydrate(() => told.push("begins"));
          api.onFinishHydration(() => told.push("ends"));
          store.setState({ theme: "dark" });
          expect(api.hasHydrated()).toBe(true);
          const isSaved = api.flush();
          await until(() => {
            expect(api.hasHydrated()).toBe(true);
            return disk.reads >= 2;
          });
          expect(await isSaved).toBe(true);
          expect(api.hasHydrated()).toBe(true);
          expect(told).toEqual([]);
          // What the app asks for itself is told as ever.
          const isLoaded = api.rehydrate();
          expect(told[0]).toBe("begins");
          await isLoaded;
          expect(told).toEqual(["begins", "ends"]);
          api.destroy();
        }
      });

      it("saves the change when nothing was there", async () => {
        const { disk, store, api } = await start(1);
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().theme).toBe("dark");
        expect(disk.state()).toEqual({ theme: "dark", notes: [] });
      });

      it("saves the change when the second read fails too, and asks no more", async () => {
        const { disk, store, api, heard } = await start(1000, entry());
        for (const theme of ["dark", "red", "blue"]) {
          store.setState({ theme });
          expect(await api.flush()).toBe(true);
          expect(disk.state()).toEqual({ theme, notes: [] });
        }
        expect(store.getState().theme).toBe("blue");
        expect(heard).toEqual(["hydrate", "hydrate"]);
        // A look for a newer version, and the read itself.
        expect(disk.reads).toBe(3);
      });

      it("doesn’t read again for something that isn’t saved", async () => {
        const { disk, store, api } = await start(1, entry());
        store.setState({ menu: true });
        await api.flush();
        await wait(30);
        expect(store.getState().notes).toEqual([]);
        expect(disk.state()).toEqual(theirs);
        store.setState({ theme: "dark" });
        await api.flush();
        expect(store.getState()).toEqual({
          ...theirs,
          menu: true,
          theme: "dark",
        });
      });

      it("reads again for a change that came while it loaded", async () => {
        const disk = createDisk(isSlow, entry());
        disk.failing = 1;
        const { store, api } = open(disk.raw, { throttleMs });
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().notes).toEqual(["mine"]);
        expect(disk.state()).toEqual(theirs);
      });

      it("saves at once after a clear", async () => {
        const { disk, store, api } = await start(1, entry());
        await api.clearStorage();
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().theme).toBe("dark");
        expect(disk.state()).toEqual({ theme: "dark", notes: [] });
        expect(disk.reads).toBe(1);
      });

      it("counts for a later load that failed, too", async () => {
        const disk = createDisk(isSlow, entry());
        const { store, api } = open(disk.raw, { throttleMs });
        await api.flush();
        // Another tab saves, and this one can't read it.
        const newer = { theme: "red", notes: ["mine", "newer"] };
        disk.items.set("app", entry(newer));
        disk.failing = 2;
        await api.rehydrate();
        disk.failing = 0;
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()).toEqual(newer);
        expect(store.getState()).toEqual({ ...initial, ...newer });
      });

      it("doesn’t remove the entry either, with `skipPersist`", async () => {
        const disk = createDisk(isSlow, entry());
        disk.failing = 1;
        const { store, api } = open(disk.raw, {
          throttleMs,
          skipPersist: ({ theme }) => theme === "dark",
        });
        await until(api.hasHydrated);
        store.setState({ theme: "dark", notes: ["new"] });
        await api.flush();
        expect(disk.state()).toEqual(theirs);
      });
    });

it("reads again with Valtio, which tells its changes later, also with flush()", async () => {
  for (const throttleMs of [undefined, 1000]) {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const state = proxy({ ...initial, notes: [] as string[] });
    const api = persistProxy<State, Saved>(state, {
      name: "app",
      storage: createJSONStorage<Saved>(() => disk.raw),
      partialize: ({ theme, notes }) => ({ theme, notes: [...notes] }),
      onError() {},
      throttleMs,
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    // With `throttleMs`, this one waits already.
    state.menu = true;
    await wait();
    state.theme = "dark";
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual({ ...theirs, theme: "dark" });
    expect(state.notes).toEqual(["mine"]);
  }
});

describe("a change after a load that failed", () => {
  interface Todos {
    theme: string;
    todos: string[];
    selected: string | null;
  }
  const none: Todos = { theme: "light", todos: [], selected: null };
  type Change = Partial<Todos>;
  /** `first` starts the second read, and `meanwhile` comes while it is on its way. */
  const play = async (
    saved: object,
    [first, meanwhile]: [Change, Change?],
    options: Partial<PersistOptions<Todos, any>> = {},
    start = none,
  ) => {
    const disk = createDisk(true, entry(saved));
    disk.failing = 1;
    const store = createStore(() => start);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      onError() {},
      ...options,
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    store.setState(first);
    if (meanwhile) {
      await until(() => disk.reads === 2);
      store.setState(meanwhile);
    }
    expect(await api.flush()).toBe(true);
    expect(disk.state() as unknown).toEqual(store.getState());
    return store.getState();
  };

  it("stays, next to what is saved in other fields", async () => {
    const saved = { ...none, todos: ["a"] };
    const dark = { theme: "dark" };
    expect(await play(saved, [dark])).toEqual({ ...saved, ...dark });
    // Also one that comes during the read.
    const selected = { selected: "a" };
    expect(await play(saved, [dark, selected])).toEqual({
      ...saved,
      ...dark,
      ...selected,
    });
  });

  it("stays in a field that the entry doesn’t have yet", async () => {
    expect(await play({ todos: ["a"] }, [{ theme: "dark" }])).toEqual({
      ...none,
      todos: ["a"],
      theme: "dark",
    });
  });

  it("goes as a whole when the storage has something else in one of its fields", async () => {
    // Half of it would be `selected: "new"`, and no such todo.
    const saved = { ...none, todos: ["a", "b"] };
    const change = { todos: ["new"], selected: "new" };
    expect(await play(saved, [change])).toEqual(saved);
    expect(
      await play(saved, [{ todos: ["new"] }, { selected: "new" }]),
    ).toEqual(saved);
  });

  it("goes as a whole also when half of it came during the first read", async () => {
    const saved = { ...none, todos: ["a", "b"] };
    const disk = createDisk(true, entry(saved));
    disk.failing = 1;
    const store = createStore(() => none);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      onError() {},
    });
    ends.push(api.destroy);
    store.setState({ todos: ["new"] });
    await until(() => disk.reads === 2);
    store.setState({ selected: "new" });
    await api.flush();
    expect(disk.state() as unknown).toEqual(saved);
  });

  it("is up to a `merge` of the app", async () => {
    const saved = { ...none, todos: ["a"] };
    const merge = (stored: unknown, now: Todos) => ({
      ...now,
      ...(stored as Todos),
    });
    expect(await play(saved, [{ theme: "dark" }], { merge })).toEqual(saved);
    expect(
      await play(saved, [{ todos: ["new"] }], {
        merge: (stored: any, now) => ({
          ...stored,
          todos: [...stored.todos, ...now.todos],
        }),
      }),
    ).toEqual({ ...none, todos: ["a", "new"] });
  });

  it("keeps the rest of a field of which only a part is saved", async () => {
    const start = { settings: { theme: "light", isOpen: true }, notes: [""] };
    const disk = createDisk(
      true,
      entry({ settings: { theme: "light" }, notes: ["mine"] }),
    );
    disk.failing = 1;
    const store = createStore(() => start);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      partialize: ({ settings: { theme }, notes }) => ({
        settings: { theme },
        notes,
      }),
      onError() {},
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    store.setState({ settings: { theme: "dark", isOpen: true } });
    await api.flush();
    expect(store.getState()).toEqual({
      settings: { theme: "dark", isOpen: true },
      notes: ["mine"],
    });
  });

  it("stays in each store, also in one that changes its state in place", async () => {
    type Options = PersistOptions<any, any>;
    const make = () => ({ theme: "light", notes: [] as string[] });
    const opens: Record<
      string,
      (options: Options) => [PersistApi<any, any>, () => void, () => any]
    > = {
      Valtio(options) {
        const state = proxy(make());
        const api = persistProxy(state, options);
        return [api, () => void (state.theme = "dark"), () => state];
      },
      MobX(options) {
        const state = observable(make());
        const change = () => runInAction(() => void (state.theme = "dark"));
        return [persistObservable(state, options), change, () => toJS(state)];
      },
      Pinia(options) {
        const store = defineStore("all", { state: make })(createPinia());
        const change = () => void (store.theme = "dark");
        return [persistPinia(store, options), change, () => store.$state];
      },
      TanStack(options) {
        const store = new Store(make());
        const change = () =>
          store.setState((state) => ({ ...state, theme: "dark" }));
        return [persistTanStack(store, options), change, () => store.state];
      },
    };
    for (const [name, attach] of Object.entries(opens)) {
      const disk = createDisk(true, entry());
      disk.failing = 1;
      const [api, change, read] = attach({
        name: "app",
        storage: createJSONStorage<any>(() => disk.raw),
        onError() {},
      });
      ends.push(api.destroy);
      await until(api.hasHydrated);
      change();
      expect(await api.flush(), name).toBe(true);
      const expected = { theme: "dark", notes: ["mine"] };
      expect(JSON.parse(JSON.stringify(read())), name).toEqual(expected);
      expect(disk.state(), name).toEqual(expected);
    }
  });

  it("goes when nobody can say what has changed", async () => {
    // Persist can't look into an object of a class.
    class Money {
      constructor(readonly cents: number) {}
    }
    const start = { ...none, money: new Money(0) };
    const saved = { ...none, todos: ["a"], money: { cents: 5 } };
    const disk = createDisk(true, entry(saved));
    disk.failing = 1;
    const store = createStore(() => start);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      onError() {},
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    store.setState({ theme: "dark" });
    await api.flush();
    expect(disk.state() as unknown).toEqual(saved);
  });

  it("goes as a whole when nobody can look into one of the changed fields", async () => {
    class Money {
      constructor(readonly cents: number) {}
    }
    const start = { theme: "light", money: null as Money | null };
    const saved = { theme: "light", money: null };
    const disk = createDisk(true, entry(saved));
    disk.failing = 1;
    const store = createStore(() => start);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      onError() {},
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    store.setState({ theme: "dark", money: new Money(5) });
    await api.flush();
    expect(store.getState()).toEqual(saved);
  });

  it("is a change since the latest failed load, and not since an earlier one", async () => {
    const saved = { theme: "dark", todos: [], selected: null };
    const disk = createDisk(true, entry(saved));
    disk.failing = 1;
    const store = createStore(() => none);
    const api = persistStore(store, {
      name: "app",
      storage: createJSONStorage<any>(() => disk.raw),
      onError() {},
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    store.setState({ selected: "a" });
    await api.flush();
    expect(store.getState().theme).toBe("dark");
    // Another tab goes back to "light", and this one can't read it. So "dark" isn't news.
    disk.items.set("app", entry({ ...saved, theme: "light", selected: "a" }));
    disk.failing = 2;
    const isLoaded = api.rehydrate();
    store.setState({ selected: null });
    await isLoaded;
    disk.failing = 0;
    await api.flush();
    expect(disk.state()?.theme).toBe("light");
  });

  it("follows one rule, whatever the fields are", async () => {
    const field = fc.constantFrom<unknown>("", "x", null, 0, [], ["x"], {});
    const all = fc.record({ theme: field, todos: field, selected: field });
    await fc.assert(
      fc.asyncProperty(all, all, all, async (start, saved, change) => {
        const keys = Object.keys(start) as (keyof Todos)[];
        const isSame = (a: unknown, b: unknown) =>
          JSON.stringify(a) === JSON.stringify(b);
        const mine = keys.filter((key) => !isSame(change[key], start[key]));
        if (mine.length === 0) return;
        const isFree = mine.every((key) => isSame(saved[key], start[key]));
        const expected = { ...saved };
        if (isFree) for (const key of mine) expected[key] = change[key];
        expect(
          await play(saved, [change as Change], {}, start as Todos),
        ).toEqual(expected as Todos);
      }),
      { numRuns: 60 },
    );
  });
});

describe("nothing is written before the second read is over", () => {
  for (const isSlow of [true, false])
    for (const throttleMs of [undefined, 20])
      for (const version of [0, 9])
        it(`by a listener that changes the store when loading ends, over version ${version}, with a storage that answers ${isSlow ? "later" : "at once"} and \`throttleMs\` ${throttleMs}`, async () => {
          // As the page "Move to Persist" recommends: `saved.onFinishHydration(start)`.
          const text = JSON.stringify({ state: theirs, version, timestamp: 1 });
          const disk = createDisk(isSlow, text);
          disk.failing = 1;
          const written: string[] = [];
          const { setItem } = disk.raw;
          disk.raw.setItem = (name, value) => {
            written.push(value);
            return setItem(name, value);
          };
          const { api, store } = open(disk.raw, {
            throttleMs,
            onOutdated() {},
          });
          api.onFinishHydration(() => store.setState({ theme: "dark" }));
          await until(() => disk.reads === 3);
          await api.flush();
          await wait(30);
          for (const value of written)
            expect(JSON.parse(value).state.notes).toEqual(["mine"]);
          expect(disk.state()?.notes).toEqual(["mine"]);
          expect(JSON.parse(disk.items.get("app")!).version).toBe(version);
        });

  it("nor before a load is over that a listener has asked for when the last one ended", async () => {
    const disk = createDisk(true, entry());
    const { api, store } = open(disk.raw);
    let isLoading = false;
    const { setItem } = disk.raw;
    const early: string[] = [];
    disk.raw.setItem = (name, value) => {
      if (isLoading) early.push(value);
      return setItem(name, value);
    };
    let hasAsked = false;
    api.onFinishHydration(() => {
      if (hasAsked) return void (isLoading = false);
      hasAsked = isLoading = true;
      void api.rehydrate();
      store.setState({ theme: "dark" });
    });
    await until(() => hasAsked);
    await api.flush();
    expect(early).toEqual([]);
    expect(disk.state()?.notes).toEqual(["mine"]);
  });

  it("by `destroy()`, when a listener of the status has begun it", async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const { api, store } = open(disk.raw, { throttleMs: 1000 });
    api.onSaveStatus((status) => {
      if (status === "saving") store.setState({ theme: "dark" });
    });
    await until(api.hasHydrated);
    store.setState({ menu: true });
    await until(() => disk.reads === 2);
    api.destroy();
    await wait(20);
    expect(disk.state()).toEqual(theirs);
  });

  it("by `destroy()`, when a listener of the status has asked for a load", async () => {
    const disk = createDisk(true, entry());
    const { api, store } = open(disk.raw, { throttleMs: 1000 });
    await api.flush();
    // Another tab has saved, and this one is just about to hear of it.
    const newer = { ...theirs, notes: ["mine", "newer"] };
    disk.items.set("app", entry(newer));
    let hasAsked = false;
    api.onSaveStatus(() => {
      if (hasAsked) return;
      hasAsked = true;
      void api.rehydrate();
    });
    store.setState({ theme: "dark" });
    expect(hasAsked).toBe(true);
    api.destroy();
    await wait(20);
    expect(disk.state()).toEqual(newer);
  });

  it("by a change that Valtio tells only then", async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const written: string[] = [];
    const { setItem } = disk.raw;
    disk.raw.setItem = (name, value) => {
      written.push(value);
      return setItem(name, value);
    };
    const state = proxy({ ...initial, notes: [] as string[] });
    const api = persistProxy<State, Saved>(state, {
      name: "app",
      storage: createJSONStorage<Saved>(() => disk.raw),
      partialize: ({ theme, notes }) => ({ theme, notes: [...notes] }),
      onError() {},
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    // The first one is told in a microtask, and the second one hasn't been told by then.
    api.onSaveStatus((status) => {
      if (status === "saving") state.notes.push("new");
    });
    state.theme = "dark";
    await until(() => disk.reads >= 2);
    await api.flush();
    expect(written.map((value) => JSON.parse(value).state.notes[0])).toEqual(
      written.map(() => "mine"),
    );
    expect(disk.state()?.notes[0]).toBe("mine");
  });
});

describe("a storage that is away for longer", () => {
  it("is read again before each try, until one has worked", async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1000;
    let isAway = true;
    const { setItem } = disk.raw;
    disk.raw.setItem = async (name, value) => {
      if (isAway) throw new Error("away");
      await setItem(name, value);
    };
    const { api, heard, store } = open(disk.raw);
    await until(api.hasHydrated);
    for (const theme of ["dark", "red"]) {
      store.setState({ theme });
      expect(await api.flush()).toBe(false);
    }
    expect(heard).toEqual(["hydrate", "hydrate", "write", "hydrate", "write"]);
    // It is back, and all that has changed meanwhile goes on top.
    disk.failing = 0;
    isAway = false;
    store.setState({ theme: "blue" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual({ theme: "blue", notes: ["mine"] });
    // From here on, all is as after any load.
    const { reads } = disk;
    store.setState({ notes: [] });
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual({ theme: "blue", notes: [] });
    expect(disk.reads).toBe(reads);
  });

  it("isn’t read again while a save of this tab is on its way", async () => {
    const disk = createDisk(true);
    let isWriting = false;
    const { getItem, setItem } = disk.raw;
    let fail!: (error: Error) => void;
    disk.raw.getItem = () => new Promise((_, reject) => (fail = reject));
    disk.raw.setItem = async (name, value) => {
      isWriting = true;
      await wait(20);
      await setItem(name, value);
    };
    const { api, store } = open(disk.raw);
    await wait();
    store.setState({ menu: true });
    disk.raw.getItem = getItem;
    fail(new Error("the read failed"));
    // Nothing is there, so the defaults are saved. That is no entry to win over a change.
    await until(() => isWriting);
    store.setState({ theme: "dark" });
    expect(await api.flush()).toBe(true);
    expect(store.getState().theme).toBe("dark");
    expect(disk.state()).toEqual({ theme: "dark", notes: [] });
  });
});

describe("a newer version that the second read finds", () => {
  const newer = JSON.stringify({ state: theirs, version: 9, timestamp: 1 });
  for (const isSlow of [true, false])
    for (const throttleMs of [undefined, 20])
      it(`stays, with a storage that answers ${isSlow ? "later" : "at once"} and \`throttleMs\` ${throttleMs}`, async () => {
        const disk = createDisk(isSlow, entry());
        disk.failing = 1;
        let count = 0;
        const { api, heard, store } = open(disk.raw, {
          throttleMs,
          migrate: (old) => old as Saved,
          onOutdated: () => void count++,
        });
        await until(api.hasHydrated);
        disk.items.set("app", newer);
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(false);
        expect(api.getSaveStatus()).toBe("failed");
        store.setState({ theme: "red" });
        expect(await api.flush()).toBe(false);
        expect(api.getSaveStatus()).toBe("failed");
        expect(disk.items.get("app")).toBe(newer);
        expect(store.getState().theme).toBe("red");
        expect(count).toBe(1);
        expect(heard).toEqual(["hydrate"]);
      });

  it("stays also when it is saved right after a second read that found nothing", async () => {
    const disk = createDisk(true);
    disk.failing = 1;
    const { api, store } = open(disk.raw, { onOutdated() {} });
    await until(api.hasHydrated);
    // Another tab saves it while this one saves its change.
    const { setItem } = disk.raw;
    let isSaved = false;
    disk.raw.setItem = async (name, value) => {
      await setItem(name, value);
      isSaved = true;
    };
    store.setState({ theme: "dark" });
    await until(() => disk.reads === 3);
    const { getItem } = disk.raw;
    disk.raw.getItem = async (name) => {
      await getItem(name);
      return newer;
    };
    await until(() => isSaved);
    await wait(10);
    disk.items.set("app", newer);
    await api.rehydrate();
    store.setState({ theme: "red" });
    expect(await api.flush()).toBe(false);
    expect(disk.items.get("app")).toBe(newer);
  });

  it("isn’t removed by a schema, a `maxAge` or a `buster` of this version either", async () => {
    const other = JSON.stringify({
      state: { shape: "new" },
      version: 9,
      timestamp: 1,
    });
    const codec = {
      ...jsonCodec<Saved>(),
      decode(text: string) {
        const found = jsonCodec<Saved>().decode(text);
        if (!found.state.notes) throw new Error("another shape");
        return found;
      },
      peek: (text: string) => JSON.parse(text),
    };
    const disk = createDisk(true, other);
    disk.failing = 1;
    const { api, store } = open(disk.raw, {
      storage: createStorage<Saved>(() => disk.raw, codec, {
        clearCorruptOnFailure: true,
      }),
      maxAge: 1000,
      buster: "old",
      onOutdated() {},
    });
    await until(api.hasHydrated);
    store.setState({ theme: "dark" });
    expect(await api.flush()).toBe(false);
    expect(disk.items.get("app")).toBe(other);
  });
});

it("still reads again when `rehydrate()` has failed too, also in the middle of it", async () => {
  for (const isDuring of [true, false]) {
    const disk = createDisk(true, entry());
    disk.failing = 3;
    const { api, store } = open(disk.raw);
    await until(api.hasHydrated);
    if (isDuring) {
      store.setState({ notes: ["new"] });
      await until(() => disk.reads === 2);
      await api.rehydrate();
    } else {
      await api.rehydrate();
      await api.rehydrate();
      store.setState({ notes: ["new"] });
    }
    disk.failing = 0;
    await api.flush();
    expect(disk.state()).toEqual(theirs);
  }
});

describe("while the store reads again", () => {
  const start = async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const tab = open(disk.raw);
    await until(tab.api.hasHydrated);
    const told: string[] = [];
    tab.api.onHydrate(() => told.push("begins"));
    tab.api.onFinishHydration(() => told.push("ends"));
    tab.store.setState({ theme: "dark" });
    await until(() => disk.reads === 2);
    return { disk, told, ...tab };
  };

  it("a load that the app asks for is told, and ends once", async () => {
    const { api, disk, store, told } = await start();
    const isLoaded = api.rehydrate();
    expect(api.hasHydrated()).toBe(false);
    expect(told).toEqual(["begins"]);
    await isLoaded;
    expect(await api.flush()).toBe(true);
    expect(api.hasHydrated()).toBe(true);
    expect(told).toEqual(["begins", "ends"]);
    expect(store.getState().notes).toEqual(["mine"]);
    expect(disk.state()).toEqual(theirs);
  });

  it("a clear ends it, and nobody is told", async () => {
    const { api, disk, store, told } = await start();
    await api.clearStorage();
    expect(api.hasHydrated()).toBe(true);
    await wait(10);
    expect(store.getState().notes).toEqual([]);
    expect(disk.items.size).toBe(0);
    store.setState({ theme: "red" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual({ theme: "red", notes: [] });
    expect(told).toEqual([]);
  });

  it("another tab that clears doesn’t take the page away", async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    let hear!: (event: any) => void;
    const { api, store } = open(disk.raw, {
      crossTab: true,
      crossTabEventTarget: {
        addEventListener: (_: string, listener: any) => (hear = listener),
        removeEventListener() {},
      } as never,
      onCrossTabRemove: () => store.setState(initial, true),
    });
    await until(api.hasHydrated);
    let count = 0;
    api.onHydrate(() => count++);
    store.setState({ theme: "dark" });
    await until(() => disk.reads === 2);
    disk.items.clear();
    hear({ key: "app", newValue: null });
    expect(api.hasHydrated()).toBe(true);
    await api.flush();
    await wait(10);
    expect(store.getState()).toEqual(initial);
    expect(disk.items.size).toBe(0);
    expect(count).toBe(0);
  });
});

describe("a load that failed for another reason", () => {
  it("is as before for a broken entry: the next change replaces it", async () => {
    const disk = createDisk(true, "{");
    const { store, api, heard } = open(disk.raw);
    await api.flush();
    store.setState({ theme: "dark" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()?.theme).toBe("dark");
    expect(heard).toEqual(["hydrate"]);
  });

  it("is as before when `migrate` or `merge` throws", async () => {
    const no = () => {
      throw new Error("no");
    };
    for (const options of [{ version: 1, migrate: no }, { merge: no }]) {
      const disk = createDisk(true, entry());
      const { store, api, heard } = open(disk.raw, options);
      await api.flush();
      store.setState({ theme: "dark" });
      expect(await api.flush()).toBe(true);
      expect(disk.state()?.theme).toBe("dark");
      expect(heard).toHaveLength(1);
    }
  });

  it("goes on with a new key when the old one is lost", async () => {
    const createKey = () =>
      crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
    const disk = createDisk(true);
    const with_ = (key: CryptoKey) =>
      open(createEncryptedStorage(() => disk.raw, { key })!);
    const old = with_(await createKey());
    old.store.setState(theirs);
    expect(await old.api.flush()).toBe(true);
    old.api.destroy();

    const key = await createKey();
    const now = with_(key);
    await now.api.flush();
    now.store.setState({ theme: "dark" });
    expect(await now.api.flush()).toBe(true);
    expect(now.heard).toEqual(["hydrate", "hydrate"]);
    const next = with_(key);
    await next.api.flush();
    expect(next.store.getState().theme).toBe("dark");
  });
});

/** The lines of the guide "With the wrong key", as they stand there. */
const runGuide = (store: object, storage: object): PersistApi<State, Saved> => {
  const guide = readFileSync(
    new URL("../../apps/docs/content/guides/encrypt.mdx", import.meta.url),
    "utf8",
  );
  const [code] = /^const saved = persistStore[^]*?^\}\);$/m.exec(guide)!;
  const saved = new Function(
    "persistStore",
    "store",
    "storage",
    `${code}\nreturn saved;`,
  )(persistStore, store, storage);
  ends.push(saved.destroy);
  return saved;
};

it("keeps the entry for the right key, with the lines of the guide", async () => {
  const createKey = () =>
    crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
  const disk = createDisk(true);
  const attach = (key: CryptoKey) => {
    const store = createStore(() => initial);
    const storage = createJSONStorage<Saved>(
      () => createEncryptedStorage(() => disk.raw, { key })!,
    );
    const saved = runGuide(store, storage!);
    return { store, saved };
  };
  const right = await createKey();
  const first = attach(right);
  first.store.setState(theirs);
  await first.saved.flush();
  first.saved.destroy();
  const before = disk.items.get("app:notes");

  const wrong = attach(await createKey());
  await wait(20);
  wrong.store.setState({ theme: "dark" });
  await wait(30);
  expect(disk.items.get("app:notes")).toBe(before!);

  const again = attach(right);
  await again.saved.flush();
  expect(again.store.getState().notes).toEqual(["mine"]);
});

it("tells it with the lines of the guide also when the read fails at once", async () => {
  // Then `onError` calls before `persistStore` has given anything back.
  const caught: unknown[] = [];
  const catchIt = (error: unknown) => void caught.push(error);
  process.on("uncaughtException", catchIt);
  ends.push(() => process.off("uncaughtException", catchIt));
  const disk = createDisk(false);
  disk.items.set("app:notes", entry());
  disk.failing = 1;
  const store = createStore(() => initial);
  runGuide(store, createJSONStorage<Saved>(() => disk.raw)!);
  await wait(20);
  store.setState({ theme: "dark" });
  await wait(20);
  expect(JSON.parse(disk.items.get("app:notes")!).state).toEqual(theirs);
  expect(caught).toEqual([]);
});

describe("a migration that another tab clears", () => {
  for (const isSlow of [true, false])
    for (const when of ["during `migrate`", "right before the write"])
      it(`writes nothing back, ${when}, with a storage that answers ${isSlow ? "later" : "at once"}`, async () => {
        const disk = createDisk(isSlow, entry());
        const { store, api, heard } = open(disk.raw, {
          version: 1,
          async migrate(old) {
            if (when === "during `migrate`") disk.items.clear();
            await wait();
            disk.items.clear();
            return old as Saved;
          },
        });
        expect(await api.flush()).toBe(true);
        await wait(10);
        expect(disk.items.size).toBe(0);
        // As with an empty storage.
        expect(store.getState()).toEqual(initial);
        expect(heard).toEqual([]);
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()?.theme).toBe("dark");
      });

  it("tells `onError` when the entry is broken by then, and leaves it", async () => {
    const disk = createDisk(
      true,
      JSON.stringify({ state: theirs, version: 0 }),
    );
    const { api, heard, store } = open(disk.raw, {
      version: 1,
      async migrate(old) {
        disk.items.set("app", "{broken");
        return old as Saved;
      },
    });
    await api.flush();
    expect(heard).toEqual(["hydrate"]);
    expect(disk.items.get("app")).toBe("{broken");
    // As with any broken entry, the next change replaces it.
    store.setState({ theme: "dark" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()?.theme).toBe("dark");
  });

  it("is saved as before when only that look fails", async () => {
    const disk = createDisk(true, entry());
    const { store, api } = open(disk.raw, {
      version: 1,
      migrate(old) {
        disk.failing = 1;
        return { ...(old as Saved), theme: "dark" };
      },
    });
    expect(await api.flush()).toBe(true);
    expect(store.getState().theme).toBe("dark");
    expect(disk.state()?.theme).toBe("dark");
  });
});
