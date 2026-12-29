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
    store.touch();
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
    const hidden = Symbol("hidden");
    const withSymbol = { [hidden]: 1 };
    const withJson = { toJSON: () => "x" };
    const bytes = new Uint8Array(2);
    for (const value of [new Secret(), withSymbol, withJson, bytes, /a/g]) {
      const { touch } = await startObjects({ list: [value] });
      expect(touch()).toBe(true);
    }
  });

  it("sees a name that a list has, and a class that became a plain object", async () => {
    const { isWritten, touch } = await startObjects({
      list: Object.assign([1], { page: 1 }),
      theme: new (class Theme {
        color = "red";
      })(),
    });
    expect(isWritten((all) => (all.theme = { color: "red" }))).toBe(true);
    expect(touch()).toBe(false);
    expect(isWritten((all) => (all.list.page = 2))).toBe(true);
    class Theme {
      color = "red";
    }
    expect(isWritten((all) => (all.theme = new Theme()))).toBe(true);
    expect(isWritten((all) => (all.theme = { color: "red" }))).toBe(true);
    expect(isWritten((all) => (all.theme = ["red"]))).toBe(true);
    expect(isWritten((all) => (all.theme = { 0: "red" }))).toBe(true);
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
    store.touch();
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
    await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    disk.entries.set("app", save({ theme: "old" }));
    store.touch();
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

  it("is only one write while a write of the same is on its way", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    for (let i = 0; i < 20; i++) store.touch();
    expect(api.getSaveStatus()).toBe("saving");
    expect(await api.flush()).toBe(true);
    expect(disk.log).toEqual(["set"]);

    // If that one fails, it is tried again, since something has changed meanwhile.
    disk.fill();
    store.set({ theme: "blue" });
    store.touch();
    await settle(2);
    disk.fill(false);
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("blue");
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

  it("is put right when the state has changed before it was copied", async () => {
    const disk = cloning();
    const store = createSource({ list: [1] }, { inPlace: true });
    const api = await open(store, { storage: objects(disk.slow([], true)) });
    const list = store.get().list as number[];
    store.edit(() => list.push(2));
    list.push(3); // Nobody is told,
    await null;
    list.pop(); // and it is taken back.
    await api.flush();
    expect(disk.entries.get("app")?.state.list).toEqual([1, 2, 3]);
    store.touch();
    await api.flush();
    expect(disk.entries.get("app")?.state.list).toEqual([1, 2]);
  });

  it("counts for nothing when it can’t be read, unless something is missing there", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    disk.blind();
    store.touch();
    await api.flush();
    expect(disk.log).toEqual([]); // Only the start of the store.
    store.set({ theme: "dark" });
    await api.flush();
    store.touch();
    await api.flush();
    expect(disk.log).toEqual(["set"]);
    expect(api.getSaveStatus()).toBe("saved");

    const old = createDisk(new Map([["app", save({ theme: "dark" })]]));
    const other = createSource();
    const merge = (saved: unknown, all: State) => ({
      ...all,
      ...(saved as Part),
      id: "new",
    });
    const storage = text(old.slow());
    const second = await open(other, { storage, merge });
    old.blind();
    other.touch();
    await second.flush();
    expect(parse(old).state.id).toBe("new");
  });

  it("stays at `destroy`, too, when another tab has saved it", async () => {
    const disk = createDisk(new Map([["app", save({ theme: "dark" })]]));
    const store = createSource();
    const merge = (saved: unknown, all: State) => ({
      ...all,
      ...(saved as Part),
      id: "new",
    });
    const storage = text(disk.slow());
    const api = await open(store, { storage, merge, throttleMs: 5 });
    const newer = save({ theme: "blue" }, { timestamp: 2000 });
    disk.entries.set("app", newer);
    store.touch();
    await api.flush();
    store.touch();
    api.destroy();
    await settle(10);
    expect(disk.entries.get("app")).toBe(newer);
  });

  it("is written by a storage that keeps no time, as always", async () => {
    let kept: Part | undefined;
    let writes = 0;
    const store = createSource();
    await open(store, {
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
    for (let i = 0; i < 3; i++) store.touch();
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

  it("isn’t known after two writes at once in a storage of the app’s own", async () => {
    const start = Date.now;
    Date.now = () => 5000;
    try {
      const disk = cloning();
      const slow = disk.slow([8, 1]);
      const store = createSource();
      const api = await open(store, { storage: { ...slow } });
      store.set({ theme: "first" });
      store.set({ theme: "second" });
      await settle(15);
      expect(disk.entries.get("app")?.state.theme).toBe("first");
      store.touch();
      await api.flush();
      expect(disk.entries.get("app")?.state.theme).toBe("second");
    } finally {
      Date.now = start;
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

  it("is looked up once for many changes of something else, and not decoded again", async () => {
    let reads = 0;
    let decoded = 0;
    const disk = createDisk();
    // A write that takes longer than a look.
    const slow = disk.slow([8]);
    const store = createSource();
    const api = await open(store, {
      storage: createStorage<Part>(
        () => ({
          ...slow,
          getItem(name) {
            reads++;
            return slow.getItem(name);
          },
        }),
        {
          encode: (value) => JSON.stringify(value),
          decode(raw) {
            decoded++;
            return JSON.parse(raw);
          },
        },
      ),
    });
    store.set({ theme: "dark" });
    reads = 0;
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < 20; i++) store.touch();
      await api.flush();
    }
    expect(disk.log).toEqual(["set"]);
    expect(reads).toBeLessThan(5);
    expect(decoded).toBe(0);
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

  it("the next change of anything saves what `merge` has made of it", async () => {
    const merge = (saved: unknown, all: State): State => ({
      ...all,
      ...(saved as Part),
      id: (saved as Part).id ?? "new",
    });
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    await open(store, { storage: text(disk.sync), merge });
    expect(disk.log).toEqual([]);
    store.touch();
    store.touch();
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
      await open(store, { storage: text(disk.sync) });
      store.touch();
      store.touch();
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

  it("never puts that start over what another tab saves at the same time", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync) });
    // This tab hears of another part first, and sees this one a moment later.
    store.touch();
    expect(disk.log).toEqual([]);
    expect(api.getSaveStatus()).toBe("saved");
    const first = save({ list: ["Emma"] }, { timestamp: Date.now() + 1 });
    disk.entries.set("app", first);
    expect(await api.flush()).toBe(true);
    store.touch();
    expect(disk.entries.get("app")).toBe(first);
    // A real change doesn’t wait for anything.
    disk.entries.clear();
    const other = createSource();
    await open(other, { storage: text(disk.sync) });
    other.touch();
    other.set({ theme: "dark" });
    expect(parse(disk).state.theme).toBe("dark");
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

  it("knows nothing when a write was on its way", async () => {
    const disk = createDisk(new Map([["app", raw]]));
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow([15])) });
    store.set({ theme: "blue" });
    await api.rehydrate();
    expect(store.get().theme).toBe("dark");
    await settle(20);
    expect(parse(disk).state.theme).toBe("blue");
    store.touch();
    await api.flush();
    expect(parse(disk).state.theme).toBe("dark");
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
    it(`that leaves out or adds something isn’t a change, with ${name}`, async () => {
      const schema = createSchema(({ theme }) => ({ theme, id: "checked" }));
      const [text_, object, own] = [createDisk(), cloning(), cloning()];
      for (const [disk, inner] of [
        [text_, text(text_.sync)],
        [object, objects(object.slow())],
        [own, own.sync],
      ] as const) {
        const storage = wrap(inner!, schema);
        const partialize = ({ theme, list }: State) => ({ theme, list });
        const first = createSource();
        const api = await open(first, { storage, partialize });
        first.set({ theme: "dark" });
        await settle(8);
        first.touch();
        await settle(8);
        expect(disk.log).toEqual(["set"]);
        api.destroy();
        const second = createSource({ list: undefined });
        await open(second, { storage, partialize });
        expect(second.get().theme).toBe("dark");
        second.touch();
        await settle(8);
        expect(disk.log).toEqual(["set"]);
      }
    });
  }

  it("that adds a default is saved with the next change of anything", async () => {
    const schema = createSchema((state) => ({ id: "random", ...state }));
    const disk = createDisk(new Map([["app", save({ theme: "dark" })]]));
    const store = createSource({ list: undefined });
    const storage = withStandardSchema(text(disk.sync)!, schema);
    await open(store, { storage });
    store.touch();
    store.touch();
    expect(disk.log).toEqual(["set"]);
    expect(parse(disk).state).toEqual({ id: "random", theme: "dark" });
  });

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
    expect(schema.asked()).toBeLessThan(4);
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
    await open(store, { storage: text(disk.sync), skipPersist });
    store.touch();
    store.touch();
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
  it("is a new version, buster or storage", async () => {
    const disk = createDisk();
    const store = createSource({ theme: "dark" });
    const api = await open(store, { storage: text(disk.sync) });
    store.touch();
    for (const options of [
      { version: 3 },
      { buster: "b" },
      { storage: text(disk.sync)! },
      { name: "app" },
      { buster: "b" },
    ]) {
      disk.log.length = 0;
      api.setOptions(options);
      store.touch();
      const isNew = "version" in options || "storage" in options;
      if (isNew) expect(disk.log).toEqual(["set"]);
    }
    expect(disk.log).toEqual([]);
    expect(parse(disk)).toMatchObject({ version: 3, buster: "b" });
  });

  it("is the next change of anything after `clearStorage`", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.sync) });
    store.set({ theme: "dark" });
    await api.clearStorage();
    expect(parse(disk)).toBeUndefined();
    store.touch();
    expect(parse(disk).state.theme).toBe("dark");

    // But not over what another tab has saved since.
    await api.clearStorage();
    const newer = save({ theme: "blue" }, { timestamp: Date.now() + 5 });
    disk.entries.set("app", newer);
    store.touch();
    expect(disk.entries.get("app")).toBe(newer);
  });

  it("is that also when the storage can’t be asked", async () => {
    const disk = createDisk();
    const store = createSource();
    const api = await open(store, { storage: text(disk.slow()) });
    store.set({ theme: "dark" });
    await api.flush();
    await api.clearStorage();
    disk.blind();
    store.touch();
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("dark");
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

describe("a look that is interrupted", () => {
  const start = async (options: Options = {}, initial: Part = {}) => {
    const disk = createDisk();
    const store = createSource(initial);
    const storage = text(disk.slow());
    const api = await open(store, { storage, ...options });
    return { api, disk, store };
  };

  it("by a reload is asked again after it", async () => {
    const { api, disk, store } = await start();
    store.set({ theme: "dark" });
    await api.flush();
    disk.entries.clear();
    store.touch();
    void api.rehydrate();
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("dark");
    expect(api.getSaveStatus()).toBe("saved");
    // Only once: the next reload has nothing to ask.
    disk.entries.clear();
    disk.log.length = 0;
    await api.rehydrate();
    await api.flush();
    expect(disk.log).toEqual([]);
  });

  it("by a reload that finds something is answered", async () => {
    const { api, disk, store } = await start({
      merge: (saved, all) => ({ ...all, ...(saved as Part), id: "new" }),
    });
    store.touch(); // This takes a second look, since nothing was there.
    await settle(4);
    disk.entries.set("app", save({ theme: "dark" }));
    await api.rehydrate();
    expect(await api.flush()).toBe(true);
    expect(disk.log).toEqual([]);
  });

  it("by a reload is a write that failed, and is tried again", async () => {
    const { api, disk, store } = await start();
    disk.entries.set("app", save({ list: [1] }));
    await api.rehydrate();
    disk.fill();
    store.set({ theme: "blue" });
    store.touch();
    const loading = api.rehydrate();
    await settle(2);
    disk.fill(false);
    await loading;
    expect(await api.flush()).toBe(true);
    expect(parse(disk).state.theme).toBe("blue");
  });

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

  it("by another name writes nothing under that name", async () => {
    const { api, disk, store } = await start();
    store.set({ theme: "of ada" });
    await api.flush();
    disk.entries.clear();
    store.touch();
    api.setOptions({ name: "bob" });
    await settle(10);
    expect(disk.entries.get("bob")).toBeUndefined();

    // A write that failed is still told.
    disk.fill();
    store.set({ theme: "of bob" });
    store.touch();
    api.setOptions({ name: "cleo" });
    await settle(10);
    expect(api.getSaveStatus()).toBe("failed");
  });

  it("by `destroy` writes at once what may be missing, and nothing else", async () => {
    // What `merge` has added was never saved.
    const first = await start({
      merge: (_, all) => ({ ...all, id: "random" }),
      skipHydration: true,
    });
    first.disk.entries.set("app", save({}));
    await first.api.rehydrate();
    first.store.touch();
    first.api.destroy();
    await settle(10);
    expect(parse(first.disk).state.id).toBe("random");

    // But there is no time to look, and another tab may have saved.
    const start_ = await start({ throttleMs: 1000 });
    start_.store.touch();
    start_.api.destroy();
    await settle(10);
    expect(start_.disk.log).toEqual([]);

    const disk = createDisk();
    const quick = createSource({ id: "random" });
    const api = await open(quick, { storage: text(disk.sync) });
    quick.touch();
    api.destroy();
    expect(parse(disk).state.id).toBe("random");
    disk.entries.clear();
    const storage = text(disk.sync);
    const last = await open(quick, { storage, throttleMs: 1000 });
    quick.touch();
    last.destroy();
    expect(parse(disk).state.id).toBe("random");

    const second = await start({ throttleMs: 1000 });
    second.store.set({ theme: "dark" });
    await second.api.flush();
    second.disk.log.length = 0;
    second.store.touch();
    second.api.destroy();
    await settle(10);
    expect(second.disk.log).toEqual([]);
    expect(second.api.getSaveStatus()).toBe("saved");

    const fourth = await start();
    fourth.disk.fill();
    fourth.store.set({ theme: "dark" });
    fourth.store.touch();
    fourth.api.destroy();
    await settle(2);
    fourth.disk.fill(false);
    await settle(10);
    expect(parse(fourth.disk).state.theme).toBe("dark");

    const third = await start({ throttleMs: 1000 });
    third.store.set({ theme: "dark" });
    third.api.destroy();
    await settle(10);
    expect(parse(third.disk).state.theme).toBe("dark");
  });
});

it("leaves `maxAge` to the last change of what is saved", async () => {
  const start = Date.now;
  let now = 1_000_000;
  Date.now = () => now;
  try {
    const disk = createDisk();
    const visit = async () => {
      const store = createSource();
      const api = await open(store, {
        storage: text(disk.sync),
        maxAge: 1000,
      });
      return { ...store, api };
    };
    const first = await visit();
    first.set({ theme: "dark" });
    first.api.destroy();
    for (let i = 0; i < 3; i++) {
      now += 300;
      const again = await visit();
      expect(again.get().theme).toBe("dark");
      again.touch();
      again.api.destroy();
    }
    // Unless the app saves the visit itself, as the guide says.
    const counted = await visit();
    counted.api.onFinishHydration(() => counted.set({ id: `visit ${now}` }));
    await counted.api.rehydrate();
    expect(parse(disk).timestamp).toBe(now);
    counted.api.destroy();
    now += 900;
    const last = await visit();
    expect(last.get().theme).toBe("dark");
    last.api.destroy();
    now += 101;
    const late = await visit();
    expect(late.get().theme).toBeUndefined();
    expect(parse(disk)).toBeUndefined();
  } finally {
    Date.now = start;
  }
});
