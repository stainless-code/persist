import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import { persistProxy } from "../adapters/sources/valtio";
import { persistStore } from "../adapters/sources/zustand";
import { createBroadcastCrossTab } from "../adapters/transport/crosstab";
import {
  createPersistRegistry,
  createStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type {
  CrossTabStorageEvent,
  PersistableSource,
  PersistApi,
  PersistOptions,
  StateStorage,
} from "./persist-core";

interface State {
  theme: string;
  filters: string[];
  /** Isn't saved. */
  menu: boolean;
}
type Saved = Pick<State, "theme" | "filters">;

const initial: State = { theme: "light", filters: [], menu: false };
const theirs: Saved = { theme: "dark", filters: ["the last person"] };
const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

/** Answers one call after the other, like IndexedDB. */
const createDisk = (entries: Record<string, object> = {}) => {
  const items = new Map(
    Object.entries(entries).map(([name, entry]) => [
      name,
      JSON.stringify(entry),
    ]),
  );
  let last: Promise<unknown> = Promise.resolve();
  const answer = <T>(work: () => T): Promise<T> => {
    const mine = last.then(() => wait(1)).then(work);
    last = mine;
    return mine;
  };
  const slow: StateStorage = {
    getItem: (name) => answer(() => items.get(name) ?? null),
    setItem: (name, text) => answer(() => void items.set(name, text)),
    removeItem: (name) => answer(() => void items.delete(name)),
  };
  const saved = (name = "app"): Saved | undefined =>
    items.has(name) ? JSON.parse(items.get(name)!).state : undefined;
  return {
    slow,
    saved,
    idle: async () => (await wait(3), await last, wait(3)),
  };
};

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

describe("a clear while the store loads", () => {
  const open = (
    entry: object,
    options: Partial<PersistOptions<State, Saved>> = {},
    hasChannel = false,
  ) => {
    const disk = createDisk({
      app: { version: 0, timestamp: Date.now(), ...entry },
    });
    const registry = createPersistRegistry();
    const store = createStore(() => initial);
    let storage = createStorage<Saved>(() => disk.slow, jsonCodec())!;
    if (hasChannel) {
      const tabs = createBroadcastCrossTab<Saved>({ channelName: "clear" })!;
      ends.push(tabs.close);
      storage = tabs.wrap(storage);
    }
    const api = persistStore(store, {
      name: "app",
      storage,
      registry,
      partialize: ({ theme, filters }) => ({ theme, filters }),
      ...options,
    });
    ends.push(api.destroy);
    return { disk, registry, store, api };
  };
  const migrate = (old: unknown) => old as Saved;

  for (const hasChannel of [false, true]) {
    const where = hasChannel ? ", with the channel" : "";

    for (const [what, options] of Object.entries({
      migrates: { version: 1, migrate },
      "migrates slowly": {
        version: 1,
        migrate: async (old: unknown) => (await wait(5), migrate(old)),
      },
    }))
      it(`brings nothing back when it ${what}${where}`, async () => {
        const { disk, registry, store, api } = open(
          { state: theirs },
          options,
          hasChannel,
        );
        // The slow one has read the entry by now.
        if (what !== "migrates") await wait(4);
        expect(api.hasHydrated()).toBe(false);
        await registry.clearAll();
        await disk.idle();
        await wait(5);
        expect(disk.saved()).toBeUndefined();
        // The storage is empty, so the load finds nothing, and the store keeps what it has.
        expect(store.getState()).toEqual(initial);
        expect(api.hasHydrated()).toBe(true);
        expect(api.getSaveStatus()).toBe("saved");
      });

    for (const [what, change] of Object.entries({
      "what is saved": { theme: "red" },
      "something else": { menu: true },
    }))
      it(`forgets a change of ${what} before it${where}`, async () => {
        const { disk, registry, store } = open(
          { state: theirs },
          {},
          hasChannel,
        );
        store.setState(change);
        await registry.clearAll();
        await disk.idle();
        expect(disk.saved()).toBeUndefined();
        expect(store.getState()).toEqual({ ...initial, ...change });
      });
  }

  it("saves a change after it", async () => {
    const { disk, registry, store, api } = open({ state: theirs });
    store.setState({ filters: ["before"] });
    const cleared = registry.clearAll();
    await null;
    store.setState({ theme: "red" });
    expect(api.getSaveStatus()).toBe("saving");
    await cleared;
    expect(await api.flush()).toBe(true);
    expect(disk.saved()).toEqual({ theme: "red", filters: ["before"] });
  });

  it("ends with `maxAge` too, for an entry that is too old or not", async () => {
    for (const timestamp of [1, Date.now()]) {
      const { disk, registry, store } = open(
        { state: theirs, timestamp },
        { maxAge: 60_000 },
      );
      store.setState({ menu: true });
      await registry.clearAll();
      await disk.idle();
      expect(disk.saved()).toBeUndefined();
      expect(store.getState().theme).toBe("light");
    }
  });

  it("says nothing about a newer version that it has read before the clear", async () => {
    let times = 0;
    const { disk, store, api } = open(
      { state: theirs },
      { onOutdated: () => times++ },
    );
    await api.flush();
    await disk.slow.setItem(
      "app",
      JSON.stringify({ state: theirs, version: 2, timestamp: Date.now() }),
    );
    const loaded = api.rehydrate();
    await api.clearStorage();
    await loaded;
    expect(times).toBe(0);
    store.setState({ theme: "red" });
    expect(await api.flush()).toBe(true);
    expect(disk.saved()?.theme).toBe("red");
  });

  it("removes nothing that was saved after the clear", async () => {
    const { disk, api } = open(
      { state: theirs, timestamp: 1 },
      { maxAge: 60_000 },
    );
    void api.clearStorage();
    // Another tab.
    void disk.slow.setItem("app", JSON.stringify({ state: theirs }));
    await disk.idle();
    await disk.idle();
    expect(disk.saved()).toEqual(theirs);
  });

  it("migrates nothing, and reports nothing", async () => {
    const calls: string[] = [];
    const { disk, api } = open(
      { state: theirs },
      {
        version: 1,
        migrate() {
          calls.push("migrate");
          throw new Error("no");
        },
        onError: (_, { phase }) => void calls.push(phase),
      },
    );
    await api.clearStorage();
    await disk.idle();
    expect(calls).toEqual([]);
    expect(api.hasHydrated()).toBe(true);
  });

  it("tells those who wait for the load, once", async () => {
    const { disk, registry, api } = open({ state: theirs });
    let times = 0;
    api.onFinishHydration(() => times++);
    await registry.clearAll();
    await disk.idle();
    expect(times).toBe(1);
  });

  it("doesn’t stop a load that begins after it", async () => {
    const { disk, api, store } = open({ state: theirs });
    void api.clearStorage();
    void disk.slow.setItem(
      "app",
      JSON.stringify({ state: { ...theirs, theme: "blue" }, version: 0 }),
    );
    await api.rehydrate();
    expect(store.getState().theme).toBe("blue");
  });
});

describe("the guide’s reset when another tab clears", () => {
  const text = readFileSync(
    new URL("../../apps/docs/content/guides/several-tabs.mdx", import.meta.url),
    "utf8",
  );
  const recipe = [...text.matchAll(/^```ts\n([^]*?)^```$/gm)]
    .map(([, code]) => code!)
    .find((code) => code.includes("store.setState(initial)"))!;
  type Options = PersistOptions<any, any>;
  /** The options of the recipe, as they stand there. */
  const optionsFor = (store: object): Options => {
    let found: Options | undefined;
    const persist = (_: unknown, options: Options) => void (found = options);
    const isDefault = ({ theme, filters }: Saved) =>
      theme === "light" && filters.length === 0;
    new Function("persistStore", "store", "initial", "isDefault", recipe)(
      persist,
      store,
      initial,
      isDefault,
    );
    return found!;
  };

  const STORES = {
    Zustand: () => {
      const store = createStore(() => initial);
      return {
        get: store.getState,
        setState: store.setState,
        persist: (options: Options) => persistStore(store, options),
      };
    },
    // Tells its changes, and so a reset too, a moment later.
    Valtio: () => {
      const state = proxy({ ...initial });
      return {
        get: (): State => ({ ...state }),
        setState: (fields: Partial<State>) => void Object.assign(state, fields),
        persist: (options: Options) => persistProxy(state, options),
      };
    },
  };

  for (const [kind, make] of Object.entries(STORES)) {
    const openTabs = async (options: Options = {} as Options) => {
      const disk = createDisk({
        app: { state: theirs, version: 0, timestamp: 1 },
      });
      const open = () => {
        const store = make();
        const tabs = createBroadcastCrossTab<Saved>({
          channelName: `reset ${kind}`,
        })!;
        const api: PersistApi<any, any> = store.persist({
          partialize: ({ theme, filters }: State) => ({ theme, filters }),
          ...optionsFor(store),
          ...options,
          name: "app",
          storage: tabs.wrap(createStorage(() => disk.slow, jsonCodec())!),
          crossTabEventTarget: tabs.crossTabEventTarget,
        });
        ends.push(() => (api.destroy(), tabs.close()));
        return { ...store, api };
      };
      const [one, two] = [open(), open()];
      await Promise.all([one.api.flush(), two.api.flush()]);
      const settle = async () => {
        for (let i = 0; i < 4; i++) await disk.idle();
      };
      return { disk, one, two, settle };
    };

    it(`keeps what the other tab saves in the same moment, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs();
      one.setState(initial);
      if (kind === "Valtio") await null;
      one.setState({ filters: ["new"] });
      await settle();
      expect(disk.saved()?.filters).toEqual(["new"]);
      expect(one.get().filters).toEqual(["new"]);
      expect(two.get().filters).toEqual(["new"]);
    });

    it(`resets the other tab, and saves nothing, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs();
      one.setState(initial);
      await settle();
      expect(two.get()).toEqual(initial);
      expect(disk.saved()).toBeUndefined();
      two.setState({ menu: true });
      await settle();
      expect(disk.saved()).toBeUndefined();
      expect(two.api.getSaveStatus()).toBe("saved");
    });

    it(`saves nothing without \`skipPersist\` either, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs({
        skipPersist: () => false,
      } as never);
      await one.api.clearStorage();
      await settle();
      expect(two.get()).toEqual(initial);
      expect(disk.saved()).toBeUndefined();
    });

    it(`saves and removes a change after it, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs();
      one.setState(initial);
      await settle();
      two.setState({ theme: "red" });
      await settle();
      expect(disk.saved()?.theme).toBe("red");
      expect(one.get().theme).toBe("red");
      two.setState({ theme: "light" });
      await settle();
      expect(disk.saved()).toBeUndefined();
      expect(one.get().theme).toBe("light");
    });

    it(`comes to the same in both tabs when both change at once, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs();
      one.setState(initial);
      two.setState({ theme: "red" });
      await settle();
      const { menu: _, ...slice } = two.get();
      expect(disk.saved() ?? { theme: "light", filters: [] }).toEqual(slice);
      expect(one.get()).toEqual(two.get());
    });

    it(`leaves a change that waits alone if it changes nothing, with ${kind}`, async () => {
      const { disk, one, two, settle } = await openTabs({
        throttleMs: 30,
        skipPersist: () => false,
        onCrossTabRemove: () => {},
      } as never);
      two.setState({ theme: "red" });
      await one.api.clearStorage();
      await settle();
      expect(await two.api.flush()).toBe(true);
      expect(disk.saved()?.theme).toBe("red");
    });
  }

  /** A tab that has saved `hats`, and hears only now that another one has cleared before. */
  const openLate = async (
    storage: (items: Map<string, string>) => StateStorage,
    options: Partial<Options> = {},
  ) => {
    const items = new Map([
      ["app", JSON.stringify({ state: { ...initial, filters: ["hats"] } })],
    ]);
    let hear: ((event: CrossTabStorageEvent) => void) | undefined;
    const store = createStore(() => initial);
    const api = persistStore(store, {
      ...optionsFor(store),
      ...options,
      name: "app",
      storage: createStorage(() => storage(items), jsonCodec())!,
      crossTabEventTarget: {
        addEventListener: (_, listener) => void (hear = listener),
        removeEventListener() {},
      },
    });
    ends.push(api.destroy);
    await api.flush();
    expect(store.getState().filters).toEqual(["hats"]);
    const hearOfClear = () => {
      hear!({ key: "app", newValue: null, storageArea: null });
      expect(store.getState().filters).toEqual([]);
    };
    const saved = () =>
      items.has("app") ? JSON.parse(items.get("app")!).state.filters : [];
    return { store, api, saved, hearOfClear };
  };
  const atOnce = (items: Map<string, string>): StateStorage => ({
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, text) => void items.set(name, text),
    removeItem: (name) => void items.delete(name),
  });
  /** Reads at once, tells it later, and takes longer to save. */
  const later = (items: Map<string, string>): StateStorage => ({
    async getItem(name) {
      const text = items.get(name) ?? null;
      await wait(3);
      return text;
    },
    setItem: async (name, text) => (await wait(10), void items.set(name, text)),
    removeItem: async (name) => (await wait(10), void items.delete(name)),
  });

  for (const [where, storage] of Object.entries({ atOnce, later }))
    for (const throttleMs of [undefined, 30]) {
      const how = `with a storage that answers ${where === "later" ? "later" : "at once"}${throttleMs ? " and `throttleMs`" : ""}`;

      it(`keeps a change right after it, ${how}`, async () => {
        const { store, api, saved, hearOfClear } = await openLate(storage, {
          throttleMs,
        });
        hearOfClear();
        store.setState({ filters: ["shoes"] });
        await wait(60);
        expect(await api.flush()).toBe(true);
        expect(store.getState().filters).toEqual(["shoes"]);
        expect(saved()).toEqual(["shoes"]);
      });

      it(`comes to the same when that is taken back, ${how}`, async () => {
        const { store, api, saved, hearOfClear } = await openLate(storage, {
          throttleMs,
        });
        hearOfClear();
        store.setState({ filters: ["shoes"] });
        await wait(5);
        store.setState({ filters: [] });
        await wait(60);
        expect(await api.flush()).toBe(true);
        expect(store.getState().filters).toEqual([]);
        expect(saved()).toEqual([]);
      });

      it(`loads the entry though something else changes, ${how}`, async () => {
        const { store, api, saved, hearOfClear } = await openLate(storage, {
          throttleMs,
        });
        hearOfClear();
        await wait(1);
        store.setState({ menu: true });
        await wait(60);
        expect(await api.flush()).toBe(true);
        expect(store.getState().filters).toEqual(["hats"]);
        expect(saved()).toEqual(["hats"]);
      });
    }

  it("leaves the entry of another part alone when it puts back its own fields", async () => {
    const items = new Map(
      Object.entries({ theme: "dark", filters: ["hats"] }).map(
        ([name, value]) => [
          name,
          JSON.stringify({ state: { [name]: value }, version: 0 }),
        ],
      ),
    );
    let hear: ((event: CrossTabStorageEvent) => void) | undefined;
    const store = createStore(() => initial);
    for (const name of ["theme", "filters"] as const) {
      const api = persistStore(store, {
        name,
        storage: createStorage<Partial<State>>(
          () => atOnce(items),
          jsonCodec(),
        )!,
        partialize: (state) => ({ [name]: state[name] }),
        skipPersist: (state) => state[name] === initial[name],
        crossTab: name === "theme",
        onCrossTabRemove: () => store.setState({ theme: initial.theme }),
        crossTabEventTarget: {
          addEventListener: (_, listener) => void (hear = listener),
          removeEventListener() {},
        },
      });
      ends.push(api.destroy);
      await api.flush();
    }
    items.delete("theme");
    hear!({ key: "theme", newValue: null, storageArea: null });
    await wait(5);
    expect(store.getState()).toEqual({ ...initial, filters: ["hats"] });
    expect([...items.keys()]).toEqual(["filters"]);
  });

  it("also counts for what a load has read before the removal", async () => {
    const items = new Map([
      ["app", JSON.stringify({ state: theirs, version: 0 })],
    ]);
    let hear: ((event: CrossTabStorageEvent) => void) | undefined;
    const store = createStore(() => initial);
    const api = persistStore(store, {
      ...optionsFor(store),
      name: "app",
      // As with an encrypted storage, the text takes a moment after it was read.
      storage: createStorage(
        () => ({
          async getItem(name) {
            const text = items.get(name) ?? null;
            await wait(5);
            return text;
          },
          setItem: (name, value) => void items.set(name, value),
          removeItem: (name) => void items.delete(name),
        }),
        jsonCodec(),
      )!,
      crossTabEventTarget: {
        addEventListener: (_, listener) => void (hear = listener),
        removeEventListener() {},
      },
    });
    ends.push(api.destroy);
    await wait(1);
    items.delete("app");
    hear!({ key: "app", newValue: null, storageArea: null });
    expect(await api.flush()).toBe(true);
    expect(store.getState()).toEqual(initial);
    expect(items.size).toBe(0);
  });

  it("loads nothing any more when it lets go of the store", async () => {
    const items = new Map([
      ["app", JSON.stringify({ state: theirs, version: 0 })],
    ]);
    let hear: ((event: CrossTabStorageEvent) => void) | undefined;
    const store = createStore(() => initial);
    const api: PersistApi<State, State> = persistStore(store, {
      name: "app",
      storage: createStorage(
        () => ({
          getItem: async (name) => items.get(name) ?? null,
          setItem: (name, value) => void items.set(name, value),
          removeItem: (name) => void items.delete(name),
        }),
        jsonCodec(),
      )!,
      crossTab: true,
      onCrossTabRemove() {
        api.destroy();
        store.setState(initial);
      },
      crossTabEventTarget: {
        addEventListener: (_, listener) => void (hear = listener),
        removeEventListener() {},
      },
    });
    await api.flush();
    expect(store.getState().theme).toBe("dark");
    hear!({ key: "app", newValue: null, storageArea: null });
    await wait(5);
    expect(store.getState()).toEqual(initial);
  });
});

describe("a source of somebody’s own", () => {
  const open = (
    subscribe: PersistableSource<State>["subscribe"],
    heard: unknown[] = [],
  ) => {
    let state = initial;
    const items = new Map([
      ["app", JSON.stringify({ state: theirs, version: 0 })],
    ]);
    const api = persistSource<State, State>(
      {
        getState: () => state,
        setState: (update) => void (state = update(state)),
        subscribe,
      },
      {
        name: "app",
        storage: createStorage(
          () => ({
            getItem: (name) => items.get(name) ?? null,
            setItem: (name, value) => void items.set(name, value),
            removeItem: (name) => void items.delete(name),
          }),
          jsonCodec(),
        )!,
        onError: (error, { phase }) => heard.push([phase, error]),
      },
    );
    return { api, items, get: () => state };
  };

  it("is loaded, cleared and let go of, though its `tellNow` throws", async () => {
    const own = new Error("mine");
    const heard: unknown[] = [];
    let isOver = false;
    const { api, items, get } = open(
      () => ({
        unsubscribe: () => void (isOver = true),
        tellNow() {
          throw own;
        },
      }),
      heard,
    );
    await wait(5);
    expect(get().theme).toBe("dark");
    void api.clearStorage();
    expect(items.size).toBe(0);
    api.destroy();
    expect(isOver).toBe(true);
    expect(heard).toEqual(Array(3).fill(["write", own]));
  });

  it("is loaded and cleared, though its `subscribe` gives nothing back", async () => {
    const { api, items, get } = open(() => undefined as never);
    await wait(5);
    expect(get().theme).toBe("dark");
    void api.clearStorage();
    expect(items.size).toBe(0);
  });
});
