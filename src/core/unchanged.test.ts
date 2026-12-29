import { afterEach, describe, expect, it } from "bun:test";

import {
  withStandardSchema,
  withStandardSchemaAsync,
} from "../adapters/codecs/standard-schema";
import type { StandardSchemaV1 } from "../adapters/codecs/standard-schema";
import {
  createStorage,
  identityCodec,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type {
  InspectHub,
  PersistableSource,
  PersistOptions,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "./persist-core";

interface State {
  list?: unknown;
  theme?: unknown;
  id?: string;
  /** Never saved. */
  ui: number;
}
type Part = Partial<State>;
type Options = Partial<PersistOptions<State, Part>>;

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** `inPlace` changes the state it has. `later` tells a change a moment later. */
const createSource = (
  initial: Part = {},
  { inPlace = false, later = false } = {},
) => {
  let state: State = { list: [], ...initial, ui: 0 };
  const listeners = new Set<() => void>();
  const tell = () => {
    for (const listener of listeners) listener();
  };
  const notify = () => (later ? queueMicrotask(tell) : tell());
  const source: PersistableSource<State> = {
    getState: () => state,
    setState(updater) {
      const next = updater(state);
      if (inPlace) Object.assign(state, next);
      else state = next;
      notify();
    },
    subscribe(listener) {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
  };
  return {
    source,
    get: () => state,
    set: (patch: Part) => source.setState((all) => ({ ...all, ...patch })),
    /** Changes something that isn't saved. */
    touch: () => source.setState((all) => ({ ...all, ui: all.ui + 1 })),
    /** For what is inside: the reference stays the same. */
    edit(change: (state: any) => void) {
      change(state);
      notify();
    },
  };
};

/** Every write and removal, and a way to be slow, full or unreadable. */
const createDisk = <TRaw = string>(entries = new Map<string, TRaw>()) => {
  const log: string[] = [];
  let isFull = false;
  let isBlind = false;
  const get = (name: string) => {
    if (isBlind) throw new Error("blind");
    return entries.get(name) ?? null;
  };
  const set = (name: string, raw: TRaw) => {
    if (isFull) throw new Error("full");
    entries.set(name, raw);
  };
  const sync: StateStorage<TRaw> = {
    getItem: get,
    setItem(name, raw) {
      log.push("set");
      set(name, raw);
    },
    removeItem(name) {
      log.push("remove");
      entries.delete(name);
    },
  };
  /** One after the other, as IndexedDB does. `delays` are for writes that overtake. */
  const slow = (delays: number[] = [], isLate = false): StateStorage<TRaw> => {
    let last: Promise<unknown> = Promise.resolve();
    const queue = <T>(work: () => T): Promise<T> => {
      const answer = last.then(() => settle(1)).then(work);
      last = answer.catch(() => {});
      return answer;
    };
    return {
      getItem: (name) => queue(() => get(name)),
      async setItem(name, raw) {
        log.push("set");
        if (isLate) await null;
        const copy = structuredClone(raw);
        const delay = delays.shift();
        if (delay === undefined) return queue(() => set(name, copy));
        await settle(delay);
        set(name, copy);
      },
      removeItem(name) {
        log.push("remove");
        return queue(() => void entries.delete(name));
      },
    };
  };
  return {
    entries,
    log,
    slow,
    sync,
    fill: (value = true) => void (isFull = value),
    blind: (value = true) => void (isBlind = value),
  };
};

const text = (backend: StateStorage) =>
  createStorage<Part>(() => backend, jsonCodec());
const objects = (backend: StateStorage<StorageValue<Part>>) =>
  createStorage<Part, StorageValue<Part>>(() => backend, identityCodec());
const cloning = () => createDisk<StorageValue<Part>>();

const apis: { destroy: () => void }[] = [];
afterEach(() => {
  for (const api of apis.splice(0)) api.destroy();
});

const open = async (
  store: ReturnType<typeof createSource>,
  options: Options,
) => {
  const api = persistSource<State, Part>(store.source, {
    name: "app",
    partialize: ({ ui: _, ...part }) => part,
    onError() {},
    ...options,
  });
  apis.push(api);
  await settle(12);
  return api;
};

const save = (state: unknown, more: object = {}) =>
  JSON.stringify({ state, version: 0, timestamp: 1000, ...more });
const parse = (disk: { entries: Map<string, string> }) => {
  const raw = disk.entries.get("app");
  return raw === undefined ? undefined : JSON.parse(raw);
};

describe("what counts as a change", () => {
  const kinds: [string, () => ReturnType<typeof prepare>][] = [
    ["a text", () => prepare(createDisk(), text)],
    ["an object", () => prepare(cloning(), objects)],
  ];
  const prepare = <TRaw>(
    disk: ReturnType<typeof createDisk<TRaw>>,
    make: (backend: StateStorage<TRaw>) => PersistStorage<Part> | undefined,
  ) => ({ log: disk.log, storage: make(disk.slow())! });

  for (const [kind, prepareKind] of kinds) {
    describe(`in ${kind}`, () => {
      const start = async (part: Part) => {
        const { log, storage } = prepareKind();
        const store = createSource({}, { inPlace: true });
        const api = await open(store, { storage });
        store.set(part);
        await api.flush();
        store.touch();
        await api.flush();
        log.length = 0;
        const isWritten = async (change: () => void) => {
          change();
          await api.flush();
          const count = log.length;
          store.touch();
          await api.flush();
          log.length = 0;
          return count > 0;
        };
        return { ...store, isWritten, log };
      };

      it("is one inside an object that stays the same", async () => {
        const { edit, isWritten } = await start({ list: [{ n: 1 }] });
        expect(await isWritten(() => edit((all) => all.list.push(2)))).toBe(
          true,
        );
        expect(await isWritten(() => edit((all) => (all.list[0].n = 5)))).toBe(
          true,
        );
        expect(await isWritten(() => edit((all) => all.list.pop()))).toBe(true);
      });

      it("isn’t one when an object is new, but the same", async () => {
        const { edit, isWritten } = await start({ list: [{ n: 1, m: [2] }] });
        const renew = () =>
          edit((all) => (all.list = structuredClone(all.list)));
        expect(await isWritten(renew)).toBe(false);
      });

      it("is the order of keys", async () => {
        const { isWritten, set } = await start({ list: { a: 1, b: 2 } });
        expect(await isWritten(() => set({ list: { b: 2, a: 1 } }))).toBe(true);
      });

      it("is a list that is only longer, and a name that is gone", async () => {
        const { edit, isWritten } = await start({ list: [1], theme: { a: 1 } });
        expect(
          await isWritten(() => edit((all) => (all.list.length = 3))),
        ).toBe(true);
        expect(await isWritten(() => edit((all) => delete all.theme.a))).toBe(
          true,
        );
      });

      it("sees a key named `length` or `__proto__`", async () => {
        const evil = JSON.parse('{"length":{"cm":1},"__proto__":7}');
        const { edit, isWritten } = await start({ list: evil });
        expect(await isWritten(() => edit((all) => all.list.length.cm++))).toBe(
          true,
        );
      });

      it("works for a state that is only a word, or empty", async () => {
        const { isWritten, set } = await start({ theme: "dark" });
        expect(await isWritten(() => set({ theme: "dark" }))).toBe(false);
        expect(await isWritten(() => set({ theme: undefined }))).toBe(true);
        expect(await isWritten(() => set({ theme: Number.NaN }))).toBe(true);
      });
    });
  }

  const startObjects = async (part: Part) => {
    const disk = cloning();
    const storage = objects(disk.sync)!;
    const store = createSource(part, { inPlace: true });
    await open(store, { storage });
    store.set({ id: "saved" });
    disk.log.length = 0;
    const isWritten = (change: (all: any) => void) => {
      store.edit(change);
      return disk.log.splice(0).length > 0;
    };
    return { isWritten, touch: () => isWritten(() => {}) };
  };

  it("looks into maps, sets and dates", async () => {
    const list = {
      map: new Map([["a", { n: 1 }]]),
      set: new Set([1]),
      date: new Date(0),
    };
    const { isWritten, touch } = await startObjects({ list });
    expect(touch()).toBe(false);
    expect(isWritten((all) => all.list.map.get("a").n++)).toBe(true);
    expect(isWritten((all) => all.list.set.add(2))).toBe(true);
    expect(isWritten((all) => all.list.date.setTime(1))).toBe(true);
    expect(touch()).toBe(false);
  });

  it("knows that a file never changes, and another one may be different", async () => {
    const file = new Blob(["a"]);
    const { isWritten, touch } = await startObjects({ list: [file] });
    expect(touch()).toBe(false);
    expect(isWritten((all) => (all.list = [new Blob(["b"])]))).toBe(true);
  });

  it("always writes what nobody can look into", async () => {
    class Secret {
      #text = "a";
      change() {
        this.#text = "b";
      }
      read = () => this.#text;
    }
    const withJson = { toJSON: () => "x" };
    const bytes = new Uint8Array(2);
    for (const value of [new Secret(), withJson, bytes, /a/g]) {
      const { touch } = await startObjects({ list: [value] });
      expect(touch()).toBe(true);
    }
  });

  it("always writes a list with gaps or with names", async () => {
    for (const list of [
      Object.assign([1], { page: 1 }),
      Object.assign([], { length: 2, 0: 1 }),
      // As many keys as its length.
      Object.assign([], { 1: 20, page: 1 }),
    ]) {
      const { touch } = await startObjects({ list });
      expect(touch()).toBe(true);
    }
  });

  it("sees a class that became a plain object", async () => {
    const { isWritten, touch } = await startObjects({
      theme: new (class Theme {
        color = "red";
      })(),
    });
    expect(isWritten((all) => (all.theme = { color: "red" }))).toBe(true);
    expect(touch()).toBe(false);
    class Theme {
      color = "red";
    }
    expect(isWritten((all) => (all.theme = new Theme()))).toBe(true);
    expect(isWritten((all) => (all.theme = { color: "red" }))).toBe(true);
    expect(isWritten((all) => (all.theme = ["red"]))).toBe(true);
    expect(isWritten((all) => (all.theme = { 0: "red" }))).toBe(true);
  });

  it("is another kind of thing with the same inside", async () => {
    const { isWritten, touch } = await startObjects({});
    const steps: unknown[] = [
      [[1, 2]],
      new Map([[1, 2]]),
      new Set([1, 2]),
      [1, 2],
      [[1], 2],
      [[1, 2]],
      { a: { b: 1 }, c: 2 },
      { a: { b: 1, c: 2 } },
      { a: { x: 1, c: 2 } },
      { a: {} },
      { a: [] },
      new Date(5),
      5,
      Number.NaN,
      0,
      -0,
      Object.assign(Object.create(null), { a: 1 }),
    ];
    for (const [i, list] of steps.entries()) {
      expect(
        isWritten((all) => (all.list = list)),
        `${i}`,
      ).toBe(true);
      expect(touch(), `${i} again`).toBe(false);
    }
  });

  it("is whether one object is in two places", async () => {
    const first = { id: 1 };
    const { isWritten, touch } = await startObjects({
      list: [first],
      theme: first,
    });
    expect(touch()).toBe(false);
    expect(isWritten((all) => (all.theme = { id: 1 }))).toBe(true);
    expect(touch()).toBe(false);
    expect(isWritten((all) => (all.theme = all.list[0]))).toBe(true);
    // Which one it is, and that it isn’t a number.
    const second = { id: 1 };
    expect(isWritten((all) => (all.list = [first, second, first]))).toBe(true);
    expect(isWritten((all) => (all.list = [first, second, second]))).toBe(true);
    for (let i = 0; i < 9; i++) {
      expect(isWritten((all) => (all.list = [first, second, i]))).toBe(true);
      expect(isWritten((all) => (all.list = [first, second, second]))).toBe(
        true,
      );
    }
  });

  it("takes a state that contains itself, and one that is too deep", async () => {
    const list: unknown[] = [1];
    list.push(list);
    const { isWritten, touch } = await startObjects({ list });
    expect(touch()).toBe(false);
    expect(isWritten((all) => (all.list[0] = 2))).toBe(true);

    let deep: unknown = 1;
    for (let i = 0; i < 100_000; i++) deep = [deep];
    const disk = cloning();
    const store = createSource({ list: deep });
    const api = await open(store, { storage: objects(disk.sync) });
    store.set({ id: "saved" });
    disk.log.length = 0;
    store.touch();
    expect(disk.log).toEqual(["set"]);
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("trusts the codec, also when it depends on something outside", async () => {
    const disk = createDisk();
    let isSecret = false;
    const store = createSource({ theme: "dark", id: "token" });
    await open(store, {
      storage: createStorage<Part>(
        () => disk.sync,
        jsonCodec({
          replacer: (key, value) =>
            isSecret && key === "id" ? undefined : value,
        }),
      ),
    });
    store.set({ theme: "blue" });
    expect(parse(disk).state.id).toBe("token");
    isSecret = true;
    store.touch();
    expect(parse(disk).state).toEqual({ list: [], theme: "blue" });
  });
});

describe("what is really there", () => {
  it("is written again after somebody has deleted it", async () => {
    for (const isSlow of [false, true]) {
      const disk = createDisk();
      const store = createSource();
      const storage = text(isSlow ? disk.slow() : disk.sync);
      const api = await open(store, { storage });
      store.set({ theme: "dark" });
      await api.flush();
      disk.entries.clear();
      const done = (store.touch(), api.flush());
      expect(await done).toBe(true);
      expect(parse(disk).state.theme).toBe("dark");
    }
  });

  it("stays when another tab has saved it, until something changes here", async () => {
    const disk = createDisk();
    const store = createSource();
    await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    store.touch();
    expect(disk.entries.get("app")).toBe(newer);
    store.set({ theme: "red" });
    expect(parse(disk).state.theme).toBe("red");
  });

  it("is replaced when it is older than what was written here", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    disk.entries.set("app", save({ theme: "old" }));
    store.touch();
    await api.flush();
    expect(parse(disk).state.theme).toBe("dark");
  });

  it("isn’t what was tried and failed", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    await api.flush();
    disk.fill();
    store.set({ theme: "blue" });
    expect(await api.flush()).toBe(false);
    expect(api.getSaveStatus()).toBe("failed");
    disk.fill(false);
    disk.log.length = 0;
    // Nothing has changed since, but it was never saved.
    store.touch();
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("blue");
    expect(disk.log).toEqual(["set"]);

    // Back to what was saved last: nobody knows what a failed write has left.
    disk.fill();
    store.set({ theme: "red" });
    await api.flush();
    disk.fill(false);
    store.set({ theme: "blue" });
    expect(await api.flush()).toBe(true);
    expect(disk.log).toEqual(["set", "set", "set"]);
  });

  it("isn’t the smaller state of `retryWrite`", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, {
      storage: text(disk.slow()),
      retryWrite: ({ state }) => {
        disk.fill(false);
        return { ...state, list: "none" };
      },
    });
    disk.fill();
    store.set({ list: [1, 2] });
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.list).toBe("none");
    store.touch();
    await api.flush();
    expect(parse(disk).state.list).toEqual([1, 2]);
  });

  it("is written again while a save is on its way, and not after it", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    store.touch();
    expect(disk.log).toEqual(["set", "set"]);
    expect(await api.flush()).toBe(true);
    for (let i = 0; i < 20; i++) store.touch();
    expect(await api.flush()).toBe(true);
    expect(disk.log).toEqual(["set", "set"]);
  });

  it("is put right when an older write ends last", async () => {
    for (const isText of [true, false]) {
      const disk = createDisk<any>();
      const store = createSource();
      const storage = isText
        ? text(disk.slow([8, 1]))
        : objects(disk.slow([8, 1]));
      const api = await open(store, { storage });
      store.set({ theme: "first" });
      store.set({ theme: "second" });
      await api.flush();
      await settle(15);
      const themeOf = (raw: any) =>
        (isText ? JSON.parse(raw) : raw).state.theme;
      expect(themeOf(disk.entries.get("app"))).toBe("first");
      store.touch();
      await api.flush();
      expect(themeOf(disk.entries.get("app"))).toBe("second");
    }
  });

  it("is looked up again when it couldn’t be read", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    await api.flush();
    disk.entries.clear();
    disk.blind();
    store.touch();
    await api.flush();
    expect(disk.log).toEqual(["set"]);
    disk.blind(false);
    store.touch();
    await api.flush();
    expect(parse(disk).state.theme).toBe("dark");
  });

  it("is written by a storage that keeps no time, as always", async () => {
    let kept: Part | undefined;
    let writes = 0;
    const store = createSource();
    const api = await open(store, {
      storage: {
        getItem: () => (kept ? { state: kept } : null),
        setItem: (_, { state }) => {
          writes++;
          kept = state;
        },
        removeItem() {},
      },
    });
    store.set({ theme: "dark" });
    for (let i = 0; i < 3; i++) {
      store.touch();
      await api.flush();
    }
    expect(writes).toBe(4);
  });

  it("is known after two writes at once, if the last one is there", async () => {
    for (const isText of [true, false]) {
      const disk = createDisk<any>();
      const store = createSource();
      const storage = isText ? text(disk.slow()) : objects(disk.slow());
      const api = await open(store, { storage });
      store.set({ theme: "first" });
      store.set({ theme: "second" });
      await api.flush();
      store.touch();
      await api.flush();
      expect(disk.log).toEqual(["set", "set"]);
    }
  });

  it("is still known when only an older write has failed", async () => {
    const disk = createDisk();
    const store = createSource();
    const slow = disk.slow();
    const api = await open(store, {
      storage: text({
        ...slow,
        setItem: async (name, raw) => {
          await slow.setItem(name, raw);
          if (raw.includes("bad")) throw new Error("bad");
        },
      }),
    });
    store.set({ theme: "bad" });
    store.set({ theme: "good" });
    await api.flush();
    await settle(5);
    store.touch();
    await api.flush();
    expect(disk.log).toEqual(["set", "set"]);
  });

  it("isn’t known after a write that has failed halfway", async () => {
    const kept: StorageValue<Part> = { state: {} };
    let isBroken = false;
    const store = createSource();
    await open(store, {
      storage: {
        getItem: () => (kept.timestamp ? kept : null),
        setItem(_, value) {
          kept.state = value.state;
          if (isBroken) throw new Error("halfway");
          Object.assign(kept, value);
        },
        removeItem() {},
      },
    });
    store.set({ theme: "dark" });
    isBroken = true;
    store.set({ theme: "blue" });
    isBroken = false;
    store.set({ theme: "dark" });
    expect(kept.state.theme).toBe("dark");
  });

  it("stays deleted, when that comes after the change of something else", async () => {
    for (const kind of ["sync", "slow"] as const) {
      const disk = createDisk();
      const { set, source, touch } = createSource();
      const storage = createStorage<Part>(
        () => (kind === "sync" ? disk.sync : disk.slow()),
        jsonCodec(),
      )!;
      const api = persistSource(source, {
        name: "app",
        storage,
        partialize: ({ theme }): Part => ({ theme }),
      });
      await api.rehydrate();
      set({ theme: "blue" });
      await api.flush();
      // A menu closes, and the app forgets everything.
      touch();
      touch();
      void storage.removeItem("app");
      await settle(250);
      expect(disk.entries.size, kind).toBe(0);
      touch();
      await settle(20);
      expect(disk.entries.size, kind).toBe(1);
    }
  });

  it("survives a storage that changes the store in the middle of a write", async () => {
    const disk = createDisk();
    const store = createSource();
    let isNested = false;
    await open(store, {
      storage: text({
        ...disk.sync,
        setItem(name, raw) {
          if (!isNested) {
            isNested = true;
            store.set({ theme: "nested" });
          }
          void disk.sync.setItem(name, raw);
        },
      }),
    });
    store.set({ theme: "outer" });
    expect(parse(disk).state.theme).toBe("outer");
    store.touch();
    expect(parse(disk).state.theme).toBe("nested");
  });
});

describe("after a load", () => {
  const raw = save({ list: [1], theme: "dark" });

  it("nothing is written, and the time stays", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    await open(store, { storage: text(disk.sync) });
    store.touch();
    expect(disk.log).toEqual([]);
    expect(disk.entries.get("app")).toBe(raw);
  });

  it("nor with a change of something else, in a storage that keeps objects", async () => {
    const disk = cloning();
    const entry = { state: { theme: "dark" }, version: 0, timestamp: 1000 };
    disk.entries.set("app", entry as never);
    const store = createSource();
    const partialize = ({ theme }: State) => ({ theme });
    await open(store, { storage: objects(disk.sync), partialize });
    expect(store.get().theme).toBe("dark");
    store.touch();
    expect(disk.log).toEqual([]);
  });

  it("the next change of anything saves what `merge` has made of it", async () => {
    const merge = (saved: unknown, all: State): State => ({
      ...all,
      ...(saved as Part),
      id: (saved as Part).id ?? "new",
    });
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync), merge });
    expect(disk.log).toEqual([]);
    store.touch();
    await api.flush();
    store.touch();
    await api.flush();
    expect(disk.log).toEqual(["set"]);
    expect(parse(disk).state.id).toBe("new");
  });

  it("doesn’t take what `merge` has made for something newer than another tab has", async () => {
    const merge = (saved: unknown, all: State): State => ({
      ...all,
      ...(saved as Part),
      id: "new",
    });
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    await open(store, { storage: text(disk.sync), merge });
    const newer = save({ theme: "blue" }, { timestamp: 2000 });
    disk.entries.set("app", newer);
    store.touch();
    expect(disk.entries.get("app")).toBe(newer);
  });

  it("notices a `merge` that changes the saved object itself", async () => {
    const mine = cloning();
    const kept = JSON.parse(raw) as StorageValue<Part>;
    const own: PersistStorage<Part> = {
      getItem: () => structuredClone(mine.entries.get("app") ?? null),
      setItem: (name, value) => mine.sync.setItem(name, structuredClone(value)),
      removeItem: (name) => mine.sync.removeItem(name),
    };
    for (const storage of [objects(mine.slow()), own]) {
      mine.entries.set("app", structuredClone(kept));
      const store = createSource();
      const api = await open(store, {
        storage,
        merge(saved, all) {
          (saved as Part).id ??= "new";
          return { ...all, ...(saved as Part) };
        },
      });
      store.touch();
      await api.flush();
      expect(mine.entries.get("app")?.state.id).toBe("new");
      api.destroy();
    }
  });

  it("gives an entry a time and a version, if it has none", async () => {
    for (const more of [{ timestamp: undefined }, { version: undefined }]) {
      const disk = createDisk(new Map([["app", save({ list: [1] }, more)]]));
      const store = createSource();
      const api = await open(store, { storage: text(disk.sync) });
      store.touch();
      await api.flush();
      store.touch();
      await api.flush();
      expect(disk.log).toEqual(["set"]);
      expect(parse(disk)).toMatchObject({ version: 0, state: { list: [1] } });
      expect(parse(disk).timestamp).toBeGreaterThan(1000);
    }
  });

  it("saves the start of the store with the first change of anything", async () => {
    const disk = createDisk();
    const store = createSource({ id: crypto.randomUUID() });
    const api = await open(store, { storage: text(disk.sync) });
    expect(disk.log).toEqual([]);
    for (let i = 0; i < 9; i++) store.touch();
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.id).toBe(store.get().id as string);
    expect(disk.log).toEqual(["set"]);
  });

  it("is a good one, too, with something that nobody can look into", async () => {
    const disk = cloning();
    const list = [new Uint8Array([1, 2])];
    disk.entries.set("app", {
      state: { list },
      version: 0,
      timestamp: 1000,
    } as never);
    const store = createSource();
    const errors: unknown[] = [];
    await open(store, {
      storage: objects(disk.sync),
      onError: (error) => void errors.push(error),
    });
    expect(store.get().list).toEqual(list);
    expect(errors).toEqual([]);
  });

  it("a change that came in is saved, whatever another tab does meanwhile", async () => {
    const disk = createDisk();
    disk.entries.set("app", save({ list: [1] }));
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    api.setOptions({
      merge(saved, now) {
        const newer = { timestamp: Date.now() + 1 };
        disk.entries.set("app", save({ list: [1, 2] }, newer));
        return { ...now, list: (saved as Part).list };
      },
    });
    const load = api.rehydrate();
    store.set({ theme: "red" });
    await load;
    await api.flush();
    expect(parse(disk).state.theme).toBe("red");
  });

  it("is still a good one when `partialize` throws", async () => {
    const disk = createDisk();
    disk.entries.set("app", save({ theme: "blue" }));
    const errors: string[] = [];
    let isBroken = false;
    const store = createSource();
    const api = await open(store, {
      storage: text(disk.sync),
      partialize({ ui: _, ...part }) {
        if (isBroken) throw new Error("broken");
        return part;
      },
      onError: (_, { phase }) => void errors.push(phase),
    });
    isBroken = true;
    const ends: unknown[] = [];
    api.setOptions({
      onRehydrateStorage: () => (_, error) => ends.push(error),
    });
    await api.rehydrate();
    expect(errors).toEqual([]);
    expect(ends).toEqual([undefined]);
    store.touch();
    expect(errors).toEqual(["write"]);
  });

  it("writes the end of a migration, also when it is the same", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const migrate = (state: unknown) => state as Part;
    await open(store, { storage: text(disk.sync), version: 1, migrate });
    store.touch();
    expect(disk.log).toEqual(["set"]);
    expect(parse(disk).version).toBe(1);
  });

  const unusable: [string, Options][] = [
    ["another version", { version: 1 }],
    [
      "a `migrate` that fails",
      {
        version: 1,
        migrate: () => {
          throw new Error("migrate");
        },
      },
    ],
    [
      "a `merge` that fails",
      {
        merge: () => {
          throw new Error("merge");
        },
      },
    ],
  ];
  for (const [what, options] of unusable) {
    it(`keeps the data after ${what}, until something changes`, async () => {
      const disk = createDisk(new Map([["app", raw]]));
      const store = createSource();
      await open(store, { storage: text(disk.sync), ...options });
      store.touch();
      expect(disk.entries.get("app")).toBe(raw);
      store.set({ theme: "blue" });
      expect(parse(disk).state.theme).toBe("blue");
    });

    it(`saves a change that came before the load ended with ${what}`, async () => {
      for (const later of [false, true]) {
        const disk = createDisk(new Map([["app", raw]]));
        const store = createSource({}, { later });
        const opening = open(store, { storage: text(disk.sync), ...options });
        store.set({ theme: "early" });
        await opening;
        expect(parse(disk).state.theme).toBe("early");
      }
    });
  }

  it("keeps what can’t be read for a moment, but not over a change", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    disk.blind();
    const store = createSource({}, { later: true });
    const api = await open(store, { storage: text(disk.sync) });
    store.touch();
    await settle();
    disk.blind(false);
    store.touch();
    await settle();
    expect(disk.entries.get("app")).toBe(raw);

    // The store tells this only after the load has failed.
    disk.blind();
    store.set({ theme: "late" });
    await api.rehydrate();
    disk.blind(false);
    await settle();
    store.touch();
    await settle();
    expect(parse(disk).state.theme).toBe("late");
  });

  it("keeps a change whose save has failed, when a reload finds nothing to use", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync), version: 1 });
    disk.fill();
    store.set({ theme: "blue" });
    disk.fill(false);
    await api.rehydrate();
    store.touch();
    expect(parse(disk).state.theme).toBe("blue");
  });

  it("saves a change whose write fails only after a reload has failed", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow([15])) });
    disk.fill();
    disk.blind();
    store.set({ theme: "blue" });
    await api.rehydrate();
    await settle(20);
    disk.fill(false);
    disk.blind(false);
    store.touch();
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("blue");
  });

  it("doesn’t take this app for an old tab, when a newer entry couldn’t be read at first", async () => {
    const world = globalThis as { window?: unknown };
    const before = world.window;
    const page = new EventTarget();
    world.window = page;
    try {
      const disk = createDisk(new Map([["app", save({}, { version: 2 })]]));
      disk.blind();
      const store = createSource();
      const outdated: string[] = [];
      await open(store, {
        storage: text(disk.sync),
        onOutdated: () => outdated.push("outdated"),
      });
      store.touch();
      disk.blind(false);
      page.dispatchEvent(new Event("focus"));
      expect(outdated).toEqual([]);
      store.set({ theme: "dark" });
      expect(parse(disk)).toMatchObject({ version: 0 });
    } finally {
      world.window = before;
    }
  });

  it("leaves what a write has brought that was on its way", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow([15])) });
    store.set({ theme: "blue" });
    await api.rehydrate();
    expect(store.get().theme).toBe("dark");
    await settle(20);
    store.touch();
    await api.flush();
    expect(parse(disk).state.theme).toBe("blue");
  });
});

describe("a schema", () => {
  const createSchema = (
    change: (state: any) => object,
    isLater = false,
  ): StandardSchemaV1<unknown, Part> & { asked: () => number } => {
    let asked = 0;
    const validate = (state: unknown) => {
      asked++;
      const result = { value: change(state) as Part };
      return isLater ? Promise.resolve(result) : result;
    };
    return {
      "~standard": { version: 1, vendor: "test", validate },
      asked: () => asked,
    };
  };
  const wraps = { withStandardSchema, withStandardSchemaAsync };

  for (const [name, wrap] of Object.entries(wraps)) {
    it(`that adds something doesn’t save it again and again, with ${name}`, async () => {
      const schema = createSchema(({ theme }) => ({ theme, id: "checked" }));
      const disk = createDisk();
      const storage = wrap(text(disk.sync)!, schema);
      const partialize = ({ theme }: State) => ({ theme });
      const store = createSource();
      const api = await open(store, { storage, partialize });
      store.set({ theme: "dark" });
      await api.flush();
      for (let i = 0; i < 3; i++) {
        store.touch();
        await api.flush();
      }
      expect(disk.log).toEqual(["set"]);
      await api.rehydrate();
      await settle(5);
      expect(disk.log).toEqual(["set"]);
    });
  }

  for (const [name, wrap] of Object.entries(wraps)) {
    it(`that adds a default is saved with the next change of anything, with ${name}`, async () => {
      const schema = createSchema(({ theme }) => ({ theme, id: "random" }));
      const disk = createDisk(new Map([["app", save({ theme: "dark" })]]));
      const store = createSource();
      const storage = wrap(text(disk.sync)!, schema);
      const partialize = ({ theme, id }: State) => ({ theme, id });
      const api = await open(store, { storage, partialize });
      store.touch();
      await api.flush();
      store.touch();
      await api.flush();
      expect(disk.log).toEqual(["set"]);
      expect(parse(disk).state).toEqual({ id: "random", theme: "dark" });
    });
  }

  for (const [name, wrap] of Object.entries(wraps)) {
    it(`doesn’t hide the text of the storage, with ${name}`, async () => {
      class Money {
        constructor(private cents: number) {}
        toJSON() {
          return this.cents;
        }
      }
      const disk = createDisk();
      const schema = createSchema((state) => state);
      const store = createSource();
      const api = await open(store, {
        storage: wrap(text(disk.sync)!, schema),
      });
      store.set({ theme: new Money(5) });
      await api.flush();
      disk.log.length = 0;
      // Another tab has saved, and there is no news here.
      const newer = save({ theme: 7 }, { timestamp: Date.now() + 5 });
      disk.entries.set("app", newer);
      store.touch();
      await api.flush();
      expect(disk.log).toEqual([]);
      store.set({ theme: new Money(6) });
      await api.flush();
      expect(parse(disk).state.theme).toBe(6);
    });
  }

  it("that refuses a state leaves it to `retryWrite`", async () => {
    const schema = createSchema((state) => {
      if (state.theme.bad) throw new Error("refused");
      return state;
    });
    const disk = createDisk(new Map([["app", save({ theme: {} })]]));
    const store = createSource({ list: undefined }, { inPlace: true });
    const api = await open(store, {
      storage: withStandardSchema(text(disk.sync)!, schema),
      retryWrite: () => ({ theme: { good: true } }),
    });
    store.edit((all) => (all.theme.bad = true));
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state).toEqual({ theme: { good: true } });
  });

  it("that answers later isn’t asked for each change of anything", async () => {
    const schema = createSchema((state) => state, true);
    const disk = createDisk(new Map([["app", save({ theme: "dark" })]]));
    const store = createSource({ list: undefined });
    const storage = withStandardSchemaAsync(text(disk.sync)!, schema);
    await open(store, { storage });
    for (let i = 0; i < 9; i++) {
      store.touch();
      await settle(1);
    }
    expect(disk.log).toEqual([]);
    expect(schema.asked()).toBe(1);
  });
});

describe("`skipPersist`", () => {
  const skipPersist = ({ list }: Part) => (list as unknown[]).length === 0;

  it("removes once, and never what another tab has saved", async () => {
    const disk = createDisk();
    const store = createSource();
    await open(store, { storage: text(disk.sync), skipPersist });
    store.set({ list: [1] });
    store.set({ list: [] });
    expect(disk.log).toEqual(["set", "remove"]);
    const newer = save({ list: [2] }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    store.touch();
    expect(disk.entries.get("app")).toBe(newer);
    expect(disk.log).toEqual(["set", "remove"]);
  });

  it("removes what was loaded, if nobody needs it", async () => {
    const disk = createDisk(new Map([["app", save({ list: [] })]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync), skipPersist });
    store.touch();
    await api.flush();
    store.touch();
    await api.flush();
    expect(disk.log).toEqual(["remove"]);
  });

  it("changes its mind although the state is the same", async () => {
    const disk = createDisk();
    let isOver = false;
    const store = createSource();
    await open(store, {
      storage: text(disk.sync),
      skipPersist: () => isOver,
    });
    store.set({ list: [1] });
    isOver = true;
    store.touch();
    isOver = false;
    store.touch();
    expect(disk.log).toEqual(["set", "remove", "set"]);
  });
});

describe("what still writes", () => {
  it("isn’t a new wrapper around the same storage", async () => {
    const disk = createDisk();
    const store = createSource();
    const storage = text(disk.sync)!;
    const api = await open(store, { storage });
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    api.setOptions({ storage: text(disk.sync) });
    store.touch();
    expect(disk.log).toEqual([]);
  });

  it("is a new version, buster or storage", async () => {
    const disk = createDisk();
    const other = createDisk(disk.entries);
    const store = createSource({ theme: "dark" });
    const api = await open(store, { storage: text(disk.sync) });
    store.touch();
    for (const options of [
      { version: 3 },
      { buster: "b" },
      { storage: text(other.sync)! },
      { name: "app" },
      { buster: "b" },
    ]) {
      disk.log.length = other.log.length = 0;
      api.setOptions(options);
      store.touch();
      const isNew = "version" in options || "storage" in options;
      if (isNew) expect([...disk.log, ...other.log]).toEqual(["set"]);
    }
    expect([...disk.log, ...other.log]).toEqual([]);
    expect(parse(disk)).toMatchObject({ version: 3, buster: "b" });
  });

  for (const later of [false, true]) {
    it(`is a change right after a load and a clear, told ${later ? "later" : "at once"}`, async () => {
      const disk = createDisk(new Map([["app", save({ theme: "dark" })]]));
      const store = createSource({}, { later });
      const api = await open(store, { storage: text(disk.sync) });
      await api.rehydrate();
      void api.clearStorage();
      store.set({ theme: "red" });
      await settle();
      expect(parse(disk)?.state.theme).toBe("red");
    });
  }

  // The loads of both parts end somewhere in these steps.
  for (const parts of [1, 2]) {
    it(`is a change right after a clear, at any moment of the start of ${parts} parts`, async () => {
      for (let steps = 0; steps < 9; steps++) {
        const disk = createDisk();
        const other = createDisk(new Map([["ids", save({ id: "new" })]]));
        const store = createSource({}, { later: true });
        const partialize = ({ theme }: State) => ({ theme });
        // So that the load of the other part comes on its own.
        const storage = text(disk.slow());
        const api = persistSource(store.source, {
          name: "app",
          storage,
          partialize,
        });
        if (parts === 2)
          persistSource(store.source, {
            name: "ids",
            storage: text(other.sync),
            partialize: ({ id }): Part => ({ id }),
          });
        for (let i = 0; i < steps; i++) await null;
        void api.clearStorage();
        store.set({ theme: "red" });
        await settle(10);
        expect(parse(disk)?.state.theme, `${steps}`).toBe("red");
      }
    });
  }

  it("isn’t one from before a clear, once the start has loaded", async () => {
    const disk = createDisk();
    const store = createSource();
    const storage = text(disk.sync);
    const api = persistSource(store.source, { name: "app", storage });
    store.set({ theme: "red" });
    await null;
    void api.clearStorage();
    await settle();
    expect(disk.entries.size).toBe(0);
  });

  it("isn’t an answer that arrives together with a clear", async () => {
    const disk = createDisk();
    const store = createSource();
    const answers: (() => void)[] = [];
    let isSlow = false;
    const plain = text(disk.sync)!;
    const storage: PersistStorage<Part> = {
      ...plain,
      peek: (name) =>
        isSlow
          ? new Promise((resolve) => {
              answers.push(() => resolve(plain.getItem(name) as null));
            })
          : plain.peek!(name),
    };
    const api = await open(store, { storage });
    store.set({ theme: "red" });
    disk.entries.clear();
    isSlow = true;
    store.touch();
    answers.shift()!();
    await settle();
    answers.shift()!();
    void api.clearStorage();
    await settle();
    expect(disk.entries.size).toBe(0);
  });

  it("is what `clearStorage` came too early for", async () => {
    const disk = createDisk();
    const store = createSource();
    const storage = text(disk.slow([15]));
    const api = await open(store, { storage, throttleMs: 1 });
    store.set({ theme: "dark" });
    await settle(5);
    store.set({ theme: "red" });
    void api.clearStorage();
    // The write that was on its way arrives after that.
    await settle(25);
    expect(parse(disk).state.theme).toBe("dark");
    store.touch();
    await settle(20);
    expect(parse(disk).state.theme).toBe("red");
  });

  it("is a change after `clearStorage`, also back to what was saved before", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    api.setOptions({ throttleMs: 5 });
    store.set({ theme: "red" });
    void api.clearStorage();
    await settle(1);
    // Another tab goes on, and this one takes its last change back.
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    store.touch();
    await settle(10);
    expect(disk.entries.get("app")).toBe(newer);
    store.set({ theme: "dark" });
    await settle(10);
    expect(parse(disk).state.theme).toBe("dark");
  });

  it("is the next change of anything after `clearStorage`", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    await api.clearStorage();
    expect(parse(disk)).toBeUndefined();
    store.touch();
    await api.flush();
    expect(parse(disk).state.theme).toBe("dark");

    // But not over what another tab has saved since.
    await api.clearStorage();
    await settle(1);
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    store.touch();
    await api.flush();
    expect(disk.entries.get("app")).toBe(newer);
  });

  it("is the button of the devtools", async () => {
    const world = globalThis as { [key: PropertyKey]: unknown };
    const KEY = Symbol.for("@stainless-code/persist/inspect/1");
    const environment = process.env.NODE_ENV;
    process.env.NODE_ENV = "development";
    world.document = { addEventListener() {} };
    delete world[KEY];
    try {
      const disk = createDisk();
      const store = createSource();
      await open(store, { storage: text(disk.sync) });
      store.set({ theme: "dark" });
      const hub = world[KEY] as InspectHub;
      const [mine] = [...hub.stores].map((entry) => entry.deref()!);
      for (let i = 0; i < 3; i++) store.touch();
      // It tells only what was really saved.
      expect(mine?.saves).toBe(1);
      expect(hub.log.at(-1)).toMatchObject({ what: "saved", times: 1 });
      mine?.save();
      expect(mine?.saves).toBe(2);
      expect(disk.log).toEqual(["set", "set"]);
    } finally {
      process.env.NODE_ENV = environment;
      delete world.document;
      delete world[KEY];
    }
  });
});

describe("the status while nothing is written", () => {
  it("stays saved, and `flush` waits for the look", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    await api.flush();
    const seen: string[] = [];
    api.onSaveStatus((status) => seen.push(status));
    store.touch();
    expect(await api.flush()).toBe(true);
    expect(seen).toEqual([]);
    disk.entries.clear();
    store.touch();
    expect(await api.flush()).toBe(true);
    expect(seen).toEqual(["saving", "saved"]);
    expect(parse(disk).state.theme).toBe("dark");
  });

  it("is over with `throttleMs` after the look, too", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, {
      storage: text(disk.slow()),
      throttleMs: 5,
    });
    store.set({ theme: "dark" });
    await api.flush();
    disk.log.length = 0;
    store.touch();
    expect(api.getSaveStatus()).toBe("saving");
    await settle(25);
    expect(api.getSaveStatus()).toBe("saved");
    expect(disk.log).toEqual([]);
  });
});

describe("a save that fails once", () => {
  for (const throttleMs of [undefined, 5]) {
    for (const canRetry of [true, false]) {
      for (const end of ["nothing", "flush", "destroy"] as const) {
        const how = `throttleMs ${throttleMs}, ${canRetry ? "a retry" : "no retry"}, and ${end} after it`;
        it(`is made up for by a change of something else, with ${how}`, async () => {
          const disk = createDisk();
          let fails = 1;
          const storage = text({
            ...disk.sync,
            async setItem(name, raw) {
              await settle(20);
              if (fails-- > 0) throw new Error("busy");
              disk.entries.set(name, raw);
            },
          });
          const store = createSource();
          const api = await open(store, {
            storage,
            throttleMs,
            ...(canRetry && { retryWrite: ({ state }) => state }),
          });
          store.set({ theme: "dark" });
          await settle(10);
          // The save is on its way, and this isn’t saved.
          store.touch();
          if (end === "flush") await api.flush();
          if (end === "destroy") api.destroy();
          await settle(80);
          expect(parse(disk)?.state.theme).toBe("dark");
          if (end !== "destroy") expect(api.getSaveStatus()).toBe("saved");
        });
      }
    }
  }
});

it("saves a change whose save fails while another part loads", async () => {
  const disk = createDisk();
  let fails = 1;
  const storage = text({
    ...disk.sync,
    async setItem(name, raw) {
      await settle(20);
      if (fails-- > 0) throw new Error("busy");
      disk.entries.set(name, raw);
    },
  });
  const store = createSource();
  const partialize = ({ theme }: State) => ({ theme });
  await open(store, { storage, partialize });
  const other = createDisk(new Map([["list", save({ list: [1] })]]));
  const list = await open(store, {
    name: "list",
    storage: text(other.sync),
    partialize: (all) => ({ list: all.list }),
  });
  store.set({ theme: "dark" });
  await list.rehydrate();
  await settle(60);
  expect(parse(disk)?.state.theme).toBe("dark");
});

describe("a look that takes its time", () => {
  /** Saved, then deleted by somebody. */
  const deleted = async (options: Options = {}) => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()), ...options });
    store.set({ theme: "dark" });
    await api.flush();
    disk.entries.clear();
    return { ...store, api, disk };
  };

  it("never writes over what another tab saves before it answers", async () => {
    const { api, disk, touch } = await deleted();
    touch();
    // The storage has read already, and the answer is on its way.
    const get = disk.entries.get.bind(disk.entries);
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.get = (name) => {
      const answer = get(name);
      disk.entries.set("app", newer);
      return answer;
    };
    await settle(10);
    await api.flush();
    expect(get("app")).toBe(newer);
  });

  it("nor when it was only about the time", async () => {
    const { api, disk, set, touch } = await deleted({ maxAge: 100 });
    set({ theme: "red" });
    await api.flush();
    await settle(5);
    const get = disk.entries.get.bind(disk.entries);
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.get = (name) => {
      const answer = get(name);
      disk.entries.set("app", newer);
      return answer;
    };
    touch();
    await settle(10);
    await api.flush();
    expect(get("app")).toBe(newer);
  });

  // What the look was for is written, as if there had been no look. Never what comes after.
  const reasons: [string, StorageValue<Part> | undefined, Options][] = [
    ["`maxAge`", { state: { list: ["important"] } }, { maxAge: 60_000 }],
    [
      "something that `merge` has added",
      { state: { list: ["important"] } },
      { merge: (saved, now) => ({ ...now, ...(saved as Part), id: "new" }) },
    ],
    ["a deleted entry", undefined, {}],
  ];
  for (const [reason, saved, options] of reasons) {
    it(`never writes what the store is after \`destroy\`, for ${reason}`, async () => {
      const timestamp = Date.now() - 30_000;
      const disk = createDisk();
      const raw = JSON.stringify({ version: 0, timestamp, ...saved });
      if (saved) disk.entries.set("app", raw);
      const store = createSource({ list: ["important"] });
      const storage = text(disk.slow());
      const api = await open(store, { storage, ...options });
      store.touch();
      api.destroy();
      store.set({ list: [], id: "" });
      await settle(30);
      expect(parse(disk).state.list).toEqual(["important"]);
      expect(parse(disk).timestamp).toBeGreaterThan(timestamp);
    });
  }

  it("leaves an entry deleted that the app deletes while it asks", async () => {
    for (const isOver of [true, false]) {
      const disk = createDisk();
      const old = { timestamp: Date.now() - 30_000 };
      disk.entries.set("app", save({ list: ["important"] }, old));
      const store = createSource();
      const storage = text(disk.slow())!;
      const api = await open(store, { storage, maxAge: 60_000 });
      store.touch();
      if (isOver) api.destroy();
      void storage.removeItem("app");
      await settle(30);
      expect(disk.entries.size).toBe(0);
    }
  });

  it("writes nothing when the state itself has changed after `destroy`", async () => {
    const disk = createDisk();
    const store = createSource({ list: ["important"] }, { inPlace: true });
    const api = await open(store, { storage: text(disk.slow()) });
    store.touch();
    api.destroy();
    store.edit((all) => (all.list.length = 0));
    await settle(30);
    expect(disk.log).toEqual([]);
  });

  it("leaves the store and the storage the same when a load comes in between", async () => {
    const disk = createDisk();
    const old = { timestamp: Date.now() - 30_000 };
    disk.entries.set("app", save({ theme: "dark" }, old));
    const store = createSource();
    const storage = text(disk.slow());
    const partialize = ({ theme }: State) => ({ theme });
    const api = await open(store, { storage, partialize, maxAge: 60_000 });
    store.touch();
    const load = api.rehydrate();
    store.set({ theme: "red" });
    await load;
    await settle(30);
    await api.flush();
    expect(store.get().theme).toBe(parse(disk).state.theme);
  });

  it("leaves an older entry alone that a load is about to bring", async () => {
    const disk = createDisk();
    const store = createSource();
    const backend = disk.slow();
    const api = await open(store, { storage: text(backend), maxAge: 1000 });
    store.set({ theme: "dark" });
    await api.flush();
    await settle(20);
    store.touch();
    const old = { timestamp: Date.now() - 500 };
    void backend.setItem("app", save({ theme: "red" }, old));
    await api.rehydrate();
    await settle(30);
    expect(store.get().theme).toBe("red");
    expect(parse(disk).state.theme).toBe("red");
  });

  it("never writes what the store is after `destroy`, when that was `undefined`", async () => {
    const disk = createDisk();
    const store = createSource({ theme: "dark" });
    const api = persistSource(store.source, {
      name: "app",
      storage: createStorage<unknown>(() => disk.slow(), jsonCodec()),
      partialize: ({ theme }: State): unknown => theme,
      merge: (theme, now) => ({ ...now, theme }),
      maxAge: 1000,
    });
    apis.push(api);
    await settle(10);
    store.set({ theme: undefined });
    await api.flush();
    await settle(20);
    store.touch();
    api.destroy();
    store.set({ theme: "red" });
    await settle(30);
    expect(parse(disk).state).toBeUndefined();
  });

  it("tries only once after `destroy`", async () => {
    let tries = 0;
    const { api, disk, touch } = await deleted({
      retryWrite: ({ state }) => (++tries < 50 ? state : undefined),
      onError() {},
    });
    touch();
    disk.fill();
    api.destroy();
    await settle(80);
    expect(tries).toBe(0);
  });

  for (const throttleMs of [undefined, 1000]) {
    it(`isn’t lost with \`destroy\`, with \`throttleMs\` ${throttleMs}`, async () => {
      const { api, disk, touch } = await deleted();
      api.setOptions({ throttleMs });
      touch();
      api.destroy();
      await settle(20);
      expect(parse(disk).state.theme).toBe("dark");
    });
  }
});

describe("a look that is interrupted", () => {
  const start = async (options: Options = {}, initial: Part = {}) => {
    const disk = createDisk();
    const store = createSource(initial);
    const storage = text(disk.slow());
    const api = await open(store, { storage, ...options });
    return { api, disk, store };
  };

  it("by a change leaves the change alone", async () => {
    const { api, disk, store } = await start();
    store.set({ theme: "dark" });
    await api.flush();
    disk.entries.clear();
    disk.log.length = 0;
    store.touch();
    store.set({ theme: "blue" });
    expect(await api.flush()).toBe(true);
    expect(disk.log).toEqual(["set"]);
    expect(parse(disk).state.theme).toBe("blue");
  });

  it("by `destroy` tells when the last write fails", async () => {
    const disk = createDisk();
    const errors: string[] = [];
    let retries = 0;
    const store = createSource();
    const api = await open(store, {
      storage: text(disk.sync),
      throttleMs: 1000,
      retryWrite: ({ state }) => (retries++ < 3 ? state : undefined),
      onError: (_, { phase }) => void errors.push(phase),
    });
    store.set({ theme: "red" });
    await api.flush();
    disk.entries.clear();
    disk.fill();
    store.touch();
    api.destroy();
    await settle();
    expect(errors).toEqual(["write"]);
    expect(retries).toBe(0);
  });

  it("by another name writes nothing under that name", async () => {
    const { api, disk, store } = await start();
    store.set({ theme: "of ada" });
    await api.flush();
    disk.entries.clear();
    store.touch();
    api.setOptions({ name: "bob" });
    await settle(10);
    expect(disk.entries.get("bob")).toBeUndefined();
  });

  it("by `destroy` goes on", async () => {
    const disk = createDisk();
    const store = createSource({ id: "random" });
    const api = await open(store, { storage: text(disk.sync) });
    store.touch();
    api.destroy();
    expect(parse(disk).state.id).toBe("random");

    const slow = await start({}, { id: "random" });
    slow.store.touch();
    slow.api.destroy();
    await settle(10);
    expect(parse(slow.disk).state.id).toBe("random");

    const waiting = await start({ throttleMs: 1000 });
    waiting.store.set({ theme: "dark" });
    waiting.api.destroy();
    await settle(10);
    expect(parse(waiting.disk).state.theme).toBe("dark");
  });
});

describe("the load of another part", () => {
  const start = async (later: boolean) => {
    const [disk, other] = [createDisk(), createDisk()];
    const store = createSource({}, { later });
    const api = await open(store, {
      storage: text(disk.sync),
      partialize: ({ list, id }) => ({ list, id }),
    });
    const load = async (theme: string) => {
      other.entries.set("app", save({ theme }));
      const partialize = (all: State) => ({ theme: all.theme });
      await open(store, { storage: text(other.sync), partialize });
      expect(store.get().theme).toBe(theme);
      await settle(5);
    };
    return { api, disk, load, store };
  };

  for (const later of [false, true]) {
    const when = later ? "a store tells it later" : "a store tells it at once";
    it(`isn’t a change, also when ${when}`, async () => {
      const { api, disk, load } = await start(later);
      await load("dark");
      await api.flush();
      expect(disk.log).toEqual([]);
    });

    it(`doesn’t hide a change, also when ${when}`, async () => {
      const { api, disk, load, store } = await start(later);
      const loading = load("dark");
      await null;
      store.set({ id: "mine" });
      await loading;
      expect(await api.flush()).toBe(true);
      expect(parse(disk).state.id).toBe("mine");
    });
  }
});

describe("the load of an unrelated store", () => {
  it("holds nothing back", async () => {
    const disk = createDisk();
    const store = createSource();
    await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    const other = createSource();
    const otherDisk = createDisk(new Map([["app", save({ theme: "red" })]]));
    disk.entries.clear();
    // One store follows the other.
    other.source.subscribe(store.touch);
    await open(other, { storage: text(otherDisk.sync) });
    expect(parse(disk).state.theme).toBe("dark");
  });
});

describe("`maxAge`", () => {
  const maxAge = 100_000;
  const at = async (run: (pass: (ms: number) => void) => Promise<void>) => {
    const real = Date.now;
    let now = 1_000_000;
    Date.now = () => now;
    try {
      await run((ms) => void (now += ms));
    } finally {
      Date.now = real;
    }
  };

  it("starts again with each change of anything, to a hundredth", () =>
    at(async (pass) => {
      const disk = createDisk();
      const store = createSource();
      const api = await open(store, { storage: text(disk.sync), maxAge });
      store.set({ theme: "dark" });
      // Someone uses the app for four times that long, and never touches the theme.
      for (let i = 0; i < 4000; i++) {
        pass(100);
        store.touch();
        if (i % 5 === 0) await api.flush();
      }
      const { timestamp } = parse(disk);
      expect(Date.now() - timestamp).toBeLessThan(maxAge / 50);
      // Not with a write each time.
      expect(disk.log.length).toBeLessThan(400);
      expect(disk.log.length).toBeGreaterThan(200);
    }));

  it("doesn’t start again with a visit, with a newer entry, or if it isn’t set", () =>
    at(async (pass) => {
      const disk = createDisk();
      const store = createSource();
      const first = await open(store, { storage: text(disk.sync), maxAge });
      store.set({ theme: "dark" });
      first.destroy();
      const before = disk.entries.get("app")!;
      pass(maxAge / 2);
      const visitor = createSource({}, { later: true });
      const api = await open(visitor, { storage: text(disk.sync), maxAge });
      await api.flush();
      expect(disk.entries.get("app")).toBe(before);

      const time = Date.now() - 5000;
      const newer = save({ list: [], theme: "blue" }, { timestamp: time });
      disk.entries.set("app", newer);
      visitor.touch();
      await api.flush();
      expect(disk.entries.get("app")).toBe(newer);
      api.destroy();

      const unlimited = createSource();
      const last = await open(unlimited, { storage: text(disk.sync) });
      pass(maxAge);
      unlimited.touch();
      await last.flush();
      expect(disk.entries.get("app")).toBe(newer);
    }));
});

it("gives each write a later time, also within one moment", async () => {
  const real = Date.now;
  Date.now = () => 5000;
  try {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow([8, 1])) });
    store.set({ theme: "first" });
    store.set({ theme: "second" });
    await settle(15);
    expect(parse(disk)).toMatchObject({ timestamp: 5000 });
    store.touch();
    await api.flush();
    expect(parse(disk)).toMatchObject({ state: { theme: "second" } });
  } finally {
    Date.now = real;
  }
});
