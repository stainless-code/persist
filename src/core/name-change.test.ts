import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { createEncryptedStorage } from "../adapters/backends/encrypted";
import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import {
  createPersistRegistry,
  createStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type {
  PersistableSource,
  PersistApi,
  PersistOptions,
  StateStorage,
} from "./persist-core";

interface Notes {
  notes: string[];
  theme?: string;
  secret?: string;
}
type Api = PersistApi<Notes>;

const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const world = globalThis as { window?: unknown };
const before = world.window;
let memory: MemoryStorage;
let page: EventTarget;

beforeEach(() => {
  memory = new MemoryStorage();
  page = new EventTarget();
  world.window = page;
});
/** In one process, a switch in the next file would ask them to save, too. */
const opened: Api[] = [];
afterEach(() => {
  for (const api of opened.splice(0)) {
    try {
      api.destroy();
    } catch {
      // `onError` of some of them throws.
    }
  }
  world.window = before;
});

/** What is saved under a name. */
const saved = (name: string): Notes | undefined => {
  const raw = memory.getItem(name);
  return raw ? JSON.parse(raw).state : undefined;
};
const save = (name: string, state: unknown, version = 1, timestamp = 1) =>
  memory.setItem(name, JSON.stringify({ state, version, timestamp }));

/** Answers later, one after the other, and writes down what it is asked. */
const createSlow = (ms = 2) => {
  const asked: string[] = [];
  let last: Promise<unknown> = Promise.resolve();
  const later = <T>(what: string, work: () => T): Promise<T> => {
    asked.push(what);
    const answer = last.then(() => settle(ms)).then(work);
    last = answer.catch(() => {});
    return answer;
  };
  const backend: StateStorage = {
    getItem: (name) => later(`get ${name}`, () => memory.getItem(name)),
    setItem: (name, raw) =>
      later(`set ${name}`, () => memory.setItem(name, raw)),
    removeItem: (name) =>
      later(`remove ${name}`, () => memory.removeItem(name)),
  };
  return { asked, backend };
};

const open = async (
  options: Partial<PersistOptions<Notes>> & {
    backend?: StateStorage;
    source?: PersistableSource<Notes>;
  } = {},
) => {
  const {
    backend = memory,
    source = createMockSource<Notes>({ notes: [] }),
    ...rest
  } = options;
  const errors: string[] = [];
  const api: Api = persistSource(source, {
    name: "a",
    version: 1,
    storage: createStorage<Notes>(() => backend, jsonCodec()),
    onError: (error, { name, phase }) =>
      errors.push(`${name} ${phase}: ${(error as Error).message}`),
    ...rest,
  });
  opened.push(api);
  if (!options.skipHydration && backend === memory) await settle();
  const type = (note: string) =>
    source.setState((all) => ({ ...all, notes: [...all.notes, note] }));
  return { api, errors, source, type };
};

const full = (isFull: (name: string) => boolean): StateStorage => ({
  getItem: (name) => memory.getItem(name),
  setItem(name, raw) {
    if (isFull(name)) throw new Error("full");
    memory.setItem(name, raw);
  },
  removeItem: (name) => memory.removeItem(name),
});

describe("another name", () => {
  it("leaves a waiting save to the old name, and keeps the state", async () => {
    const { api, source, type } = await open({ throttleMs: 5 });
    type("by a");
    api.setOptions({ name: "b" });
    await settle(15);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toBeUndefined();
    expect(source.getState()).toEqual({ notes: ["by a"] });
    type("by b");
    await settle(15);
    expect(saved("b")).toEqual({ notes: ["by a", "by b"] });
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("leaves it in the old storage, with the old version", async () => {
    const other = new MemoryStorage();
    const { api, type } = await open({
      throttleMs: 5,
    });
    type("by a");
    api.setOptions({
      name: "b",
      version: 2,
      storage: createStorage<Notes>(() => other, jsonCodec()),
    });
    await settle(15);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
    expect(other.getItem("a")).toBeNull();
    expect(other.getItem("b")).toBeNull();
  });

  it("lets a `retryWrite` go on under the old name, also while the new one is used", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    api.setOptions({ name: "b", version: 2 });
    await api.rehydrate();
    type("by b");
    isFull = false;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
    expect(saved("b")).toEqual({ notes: ["by a", "by b"] });
  });

  it("ends that `retryWrite` with `destroy`, and with a newer save of its name", async () => {
    for (const end of ["destroy", "newer"]) {
      let isFull = true;
      let tries = 0;
      const { api, source, type } = await open({
        backend: full((name) => name === "a" && isFull),
        retryWrite: async ({ state }) => {
          tries++;
          await settle();
          return state;
        },
      });
      type("by a");
      api.setOptions({ name: "b" });
      if (end === "destroy") api.destroy();
      else {
        api.setOptions({ name: "a" });
        isFull = false;
        source.setState(() => ({ notes: ["newer"] }));
      }
      isFull = false;
      const [many, raw] = [tries, memory.getItem("a")];
      await settle(20);
      expect(tries).toBe(many);
      expect(memory.getItem("a")).toBe(raw);
      memory.clear();
    }
  });

  it("tells `onError` the name that wasn’t saved", async () => {
    const { api, errors, type } = await open({
      backend: {
        getItem: async (name) => memory.getItem(name),
        setItem: async () => {
          await settle();
          throw new Error("full");
        },
        removeItem: async () => {},
      },
    });
    await api.flush();
    type("by a");
    api.setOptions({ name: "b" });
    await settle(20);
    expect(errors).toEqual(["a write: full"]);
  });

  it("leaves a change that waits for a reload to the old name", async () => {
    const { backend } = createSlow();
    const { api, type } = await open({ backend });
    await api.flush();
    void api.rehydrate();
    type("by a");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    await api.flush();
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toBeUndefined();
  });

  it("doesn’t replace what was never loaded", async () => {
    save("a", { notes: ["old a"], theme: "dark" });
    const untouched = memory.getItem("a");
    const { backend } = createSlow();
    const { api, source, type } = await open({ backend });
    type("early");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    await api.flush();
    expect(memory.getItem("a")).toBe(untouched);
    expect(saved("b")).toBeUndefined();
    expect(source.getState()).toEqual({ notes: ["early"] });
  });

  it("writes the result of `migrate` back to where it is from", async () => {
    save("a", { old: ["by a"] }, 0);
    save("b", { notes: ["by b"], pages: 1 }, 2);
    const raw = memory.getItem("b");
    const { api, type } = await open({
      migrate: async (state) => {
        await settle();
        return { notes: (state as { old: string[] }).old ?? [] };
      },
    });
    api.setOptions({ name: "b" });
    while (!api.hasHydrated()) await settle();
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(memory.getItem("b")).toBe(raw);
    // That save says nothing about the new name, which starts with newer data.
    await api.rehydrate();
    type("by b");
    expect(saved("b")?.notes).toContain("by b");
  });

  it("lets a load end with the options it began with: `maxAge` and `buster`", async () => {
    for (const next of [{ maxAge: 1 }, { buster: "of b" }]) {
      save("a", { notes: ["by a"] }, 1, Date.now() - 500);
      const raw = memory.getItem("a");
      const { asked, backend } = createSlow();
      const { api, source } = await open({ backend, maxAge: 60_000 });
      api.setOptions({ name: "b", ...next });
      while (!api.hasHydrated()) await settle();
      expect(memory.getItem("a")).toBe(raw);
      expect(asked.join()).not.toContain("remove");
      expect(source.getState()).toEqual({ notes: ["by a"] });
      api.destroy();
    }
  });

  it("lets a load end with the options it began with: `version`, `migrate` and `merge`", async () => {
    save("a", { notes: ["by a"] });
    const raw = memory.getItem("a");
    const { asked, backend } = createSlow();
    const { api, errors, source } = await open({ backend });
    api.setOptions({
      name: "b",
      version: 2,
      migrate: () => ({ notes: ["migrated for b"] }),
      merge: () => ({ notes: ["merged for b"] }),
    });
    while (!api.hasHydrated()) await settle();
    expect(source.getState()).toEqual({ notes: ["by a"] });
    expect(memory.getItem("a")).toBe(raw);
    expect(asked.join()).not.toContain("set");
    expect(errors).toEqual([]);
  });

  it("tells the `onError` of the name it is about", async () => {
    save("a", { notes: [] }, 7);
    const { backend } = createSlow();
    const { api, errors } = await open({ backend });
    const other: string[] = [];
    api.setOptions({ name: "b", onError: () => other.push("b") });
    while (!api.hasHydrated()) await settle();
    expect(errors.join()).toStartWith("a migrate:");
    expect(other).toEqual([]);
  });

  it("saves what waited for a load on `destroy`, when a listener loads again", async () => {
    save("a", { notes: ["x"] });
    const { api, source } = await open({ backend: slowReads(5) });
    source.setState((all) => ({ ...all, theme: "typed" }));
    const stop = api.onFinishHydration(() => {
      stop();
      void api.rehydrate();
      void api.rehydrate();
      void Promise.resolve().then(() => api.destroy());
    });
    await settle(30);
    expect(saved("a")).toMatchObject({ notes: ["x"], theme: "typed" });
  });

  it("saves what waited for a load, also when a listener of its end throws", async () => {
    save("a", { notes: ["x"] });
    const { api, source } = await open({ backend: slowReads(5) });
    source.setState((all) => ({ ...all, theme: "typed" }));
    api.onFinishHydration(() => {
      throw new Error("no way");
    });
    await settle(30);
    expect(saved("a")).toMatchObject({ notes: ["x"], theme: "typed" });
  });

  it("saves what a load has brought, also when the store throws after it", async () => {
    save("a", { notes: ["x"] });
    const source = createMockSource<Notes>({ notes: [] });
    const { api } = await open({
      source: {
        ...source,
        setState(updater) {
          source.setState(updater);
          throw new Error("no way");
        },
      },
      backend: slowReads(5),
    });
    source.setState((all) => ({ ...all, theme: "typed" }));
    api.onFinishHydration(() => api.setOptions({ name: "b" }));
    await settle(30);
    expect(saved("a")).toEqual({ notes: ["x"], theme: "typed" });
  });

  it("saves what waited for a load when its end brings another name", async () => {
    for (const where of ["onFinishHydration", "onRehydrateStorage"]) {
      const { backend } = createSlow();
      let isArmed = false;
      const rename = () => {
        if (isArmed) api.setOptions({ name: "b" });
      };
      const { api, type } = await open({
        backend,
        ...(where === "onRehydrateStorage" && {
          onRehydrateStorage: () => rename,
        }),
      });
      if (where === "onFinishHydration") api.onFinishHydration(rename);
      await api.flush();
      isArmed = true;
      void api.rehydrate();
      type("by a");
      await api.flush();
      await settle(10);
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(saved("b")).toBeUndefined();
      api.destroy();
      memory.clear();
    }
  });

  it("leaves what the next one types out of the result of `migrate`", async () => {
    save("a", { old: ["by a"] }, 0);
    const { backend } = createSlow(4);
    const { api, source } = await open({
      backend,
      migrate: async (state) => {
        await settle(10);
        return { notes: (state as { old: string[] }).old };
      },
    });
    api.setOptions({ name: "b" });
    source.setState((all) => ({ ...all, theme: "by b" }));
    while (!api.hasHydrated()) await settle();
    await api.flush();
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
    expect(saved("b")?.theme).toBe("by b");
  });

  it("leaves the entry of the old name when `migrate` gives nothing back", async () => {
    save("a", { notes: ["by a"] }, 0);
    const raw = memory.getItem("a");
    const { backend } = createSlow();
    const { api } = await open({
      backend,
      migrate: () => undefined as never,
    });
    api.setOptions({ name: "b" });
    while (!api.hasHydrated()) await settle();
    expect(memory.getItem("a")).toBe(raw);
    expect(saved("b")).toBeUndefined();
  });

  it("clears the name it was asked for, also when a listener goes on to another one", async () => {
    save("b", { notes: ["by b"] });
    const { api, type } = await open({ throttleMs: 1000 });
    type("by a");
    api.onSaveStatus((status) => {
      if (status === "saved") api.setOptions({ name: "b" });
    });
    await api.clearStorage();
    expect(saved("a")).toBeUndefined();
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  it("keeps a waiting change when the end of a load starts another load", async () => {
    for (const throttleMs of [undefined, 5]) {
      const { backend } = createSlow();
      const { api, type } = await open({ backend, throttleMs });
      await api.flush();
      const stop = api.onFinishHydration(() => {
        stop();
        void api.rehydrate();
      });
      void api.rehydrate();
      type("by a");
      expect(await api.flush()).toBe(true);
      expect(saved("a")).toEqual({ notes: ["by a"] });
      api.destroy();
      memory.clear();
    }
  });

  it("deletes what is too old where it found it", async () => {
    save("a", { notes: ["by a"] });
    const { backend } = createSlow();
    const { api } = await open({ backend, maxAge: 1000 });
    save("b", { notes: ["by b"] }, 1, Date.now());
    api.setOptions({ name: "b" });
    while (!api.hasHydrated()) await settle();
    expect(saved("a")).toBeUndefined();
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  /** Nothing can be saved under `a`, until it is told to. */
  const openFull = async (backendOf = (backend: StateStorage) => backend) => {
    let isFull = true;
    let tries = 0;
    const opened = await open({
      backend: backendOf(full((name) => name === "a" && isFull)),
      retryWrite: async ({ state }) => {
        tries++;
        await settle();
        return state;
      },
    });
    return { ...opened, makeRoom: () => (isFull = false), tries: () => tries };
  };

  it("brings back what is still unsaved when the name comes back, and doesn’t wait for the storage", async () => {
    save("a", { notes: ["old a"] });
    const { api, makeRoom, source, tries, type } = await openFull();
    type("by a");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["old a", "by a"] });
    expect(api.hasHydrated()).toBe(true);
    expect(api.getSaveStatus()).toBe("saving");
    makeRoom();
    expect(await api.flush()).toBe(true);
    expect(saved("a")).toEqual({ notes: ["old a", "by a"] });
    expect(saved("b")).toEqual({ notes: ["by b"] });
    // And only one of them was trying.
    const many = tries();
    await settle(20);
    expect(tries()).toBe(many);
  });

  it("goes on trying when a name comes back only for a moment", async () => {
    const { api, makeRoom, source, type } = await openFull();
    type("by a");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    void api.rehydrate();
    api.setOptions({ name: "c" });
    await api.rehydrate();
    makeRoom();
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("c")).toBeUndefined();
  });

  it("finds what a slow save has written when the name comes back", async () => {
    const { asked, backend } = createSlow();
    const { api, source, type } = await open({ backend });
    await api.flush();
    type("by a");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    await api.rehydrate();
    await api.flush();
    expect(source.getState()).toEqual({ notes: ["by a"] });
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(asked.filter((what) => what === "set a")).toHaveLength(1);
  });

  it("clears a name for good, also one that came back with something unsaved", async () => {
    const { api, makeRoom, type } = await openFull();
    type("by a");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    api.clearStorage();
    await api.rehydrate();
    makeRoom();
    await settle(20);
    expect(saved("a")).toBeUndefined();
  });

  it("saves for the old name only what was there, when `toPlain` copies lists that change in place", async () => {
    let isFull = true;
    const state: Notes = { notes: [] };
    const listeners = new Set<() => void>();
    const { api } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
      source: {
        getState: () => state,
        setState: (updater) => void Object.assign(state, updater(state)),
        subscribe(listener) {
          listeners.add(listener);
          return { unsubscribe: () => listeners.delete(listener) };
        },
        toPlain: structuredClone,
      },
    });
    const push = (note: string) => {
      state.notes.push(note);
      for (const listener of listeners) listener();
    };
    push("by a");
    api.setOptions({ name: "b" });
    push("by b");
    isFull = false;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toEqual({ notes: ["by a", "by b"] });
  });

  it("doesn’t share a list with the store when a name comes back", async () => {
    let isFull = true;
    const state: Notes = { notes: [] };
    const listeners = new Set<() => void>();
    const tell = () => {
      for (const listener of listeners) listener();
    };
    const { api } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
      source: {
        getState: () => state,
        setState: (updater) => void Object.assign(state, updater(state)),
        subscribe(listener) {
          listeners.add(listener);
          return { unsubscribe: () => listeners.delete(listener) };
        },
        toPlain: structuredClone,
      },
    });
    state.notes.push("by a");
    tell();
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    api.setOptions({ name: "b" });
    state.notes.push("by b");
    tell();
    isFull = false;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("leaves the next name alone when a listener notes in the store that a save failed", async () => {
    const { api, source, type } = await open({
      backend: full((name) => name === "a"),
      throttleMs: 5,
    });
    api.onSaveStatus((status) => {
      if (status === "failed")
        source.setState((all) => ({ ...all, theme: "with a warning" }));
    });
    type("by a");
    api.setOptions({ name: "b" });
    await settle(20);
    expect(saved("b")).toBeUndefined();
    expect(api.getSaveStatus()).toBe("failed");
    expect(source.getState().theme).toBe("with a warning");
  });

  it("goes on with the right name when a listener of the state sets another one", async () => {
    save("a", { notes: ["old a"], theme: "of a" }, 0);
    save("b", { notes: ["old b"] });
    const { api, source } = await open({
      skipHydration: true,
      migrate: (state) => state as Notes,
    });
    const stop = source.subscribe(() => {
      stop.unsubscribe();
      api.setOptions({ name: "b" });
      void api.rehydrate();
    });
    await api.rehydrate();
    await api.flush();
    expect(source.getState().notes).toEqual(["old b"]);
    expect(saved("b")).toEqual({ notes: ["old b"] });
    expect(saved("a")).toEqual({ notes: ["old a"], theme: "of a" });
  });

  it("keeps nothing of a name once it is saved and loaded", async () => {
    const { api, type } = await open();
    const kept: WeakRef<object>[] = [];
    for (let turn = 0; turn < 50; turn++) {
      const onError = () => {};
      kept.push(new WeakRef(onError));
      api.setOptions({ name: `doc:${turn}`, onError });
      type("x");
    }
    await settle();
    Bun.gc(true);
    await settle();
    Bun.gc(true);
    const left = kept.filter((ref) => ref.deref()).length;
    expect(left).toBeLessThan(10);
  });
});

describe("a tab that stopped as an old one", () => {
  const stopAsOld = async (options: Partial<PersistOptions<Notes>> = {}) => {
    let outdated = 0;
    const opened = await open({ onOutdated: () => outdated++, ...options });
    opened.type("by a");
    save("a", { pages: 1 }, 2, 2);
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "a" }));
    expect(opened.api.getSaveStatus()).toBe("failed");
    return { ...opened, outdated: () => outdated };
  };

  it("stays so under another name, and when the first one comes back", async () => {
    const { api, outdated, type } = await stopAsOld();
    save("b", { pages: 2 }, 2, 2);
    for (const name of ["b", "c", "a"]) {
      const raw = memory.getItem(name);
      api.setOptions({ name });
      await api.rehydrate();
      type("too old");
      await settle();
      expect(memory.getItem(name)).toBe(raw);
      expect(api.getSaveStatus()).toBe("failed");
      expect(api.hasHydrated()).toBe(true);
    }
    expect(outdated()).toBe(1);
  });

  it("deletes nothing, and still shows what it can read", async () => {
    const { api, source } = await stopAsOld({ maxAge: 60_000 });
    save("b", { notes: ["by b"] }, 1, Date.now());
    save("c", { notes: ["too old"] }, 1, 1);
    const raw = memory.getItem("c");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    expect(source.getState().notes).toEqual(["by b"]);
    api.setOptions({ name: "c" });
    await api.rehydrate();
    expect(memory.getItem("c")).toBe(raw);
  });

  it("doesn’t let its codec clean up what it can’t read any more", async () => {
    const isOurs = (state: unknown) => "notes" in (state as object);
    const { api } = await stopAsOld({
      storage: createStorage<Notes>(
        () => memory,
        {
          encode: JSON.stringify,
          peek: (raw) => JSON.parse(raw),
          decode(raw) {
            const value = JSON.parse(raw);
            if (!isOurs(value.state)) throw new Error("not our shape");
            return value;
          },
        },
        { clearCorruptOnFailure: true },
      ),
    });
    save("b", { pages: 2 }, 2, 2);
    const raw = memory.getItem("b");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    expect(memory.getItem("b")).toBe(raw);
  });

  it("stops trying for the names it has left, too", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full((name) => name === "a" && isFull),
      onOutdated() {},
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    type("by b");
    save("b", { pages: 1 }, 2, 2);
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "b" }));
    isFull = false;
    await settle(20);
    expect(saved("a")).toBeUndefined();
  });

  it("starts anew with another `version`", async () => {
    const { api, outdated, type } = await stopAsOld();
    api.setOptions({ name: "b", version: 2 });
    await api.rehydrate();
    type("by b");
    expect(saved("b")?.notes).toContain("by b");
    expect(api.getSaveStatus()).toBe("saved");
    save("b", { pages: 1 }, 3, 3);
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "b" }));
    expect(outdated()).toBe(2);
  });
});

const on = (backend: StateStorage) =>
  createStorage<Notes>(() => backend, jsonCodec())!;
const entry = (state: unknown, version = 1, timestamp = Date.now()) =>
  JSON.stringify({ state, version, timestamp });
const stateIn = (store: MemoryStorage, name = "a"): unknown => {
  const raw = store.getItem(name);
  return raw && JSON.parse(raw).state;
};
/** Reads what is there at once, and answers later. So a save can end in between. */
const slowReads = (ms: number, writes = 0): StateStorage => ({
  async getItem(name) {
    const raw = memory.getItem(name);
    await settle(ms);
    return raw;
  },
  async setItem(name, raw) {
    await settle(writes);
    memory.setItem(name, raw);
  },
  async removeItem(name) {
    await settle(writes);
    memory.removeItem(name);
  },
});
/** Tries again a moment later, with the same state. */
const tryAgain: PersistOptions<Notes>["retryWrite"] = async ({ state }) => {
  await settle();
  return state;
};

describe("another storage under the same name", () => {
  let others: MemoryStorage;
  beforeEach(() => {
    others = new MemoryStorage();
    others.setItem("a", entry({ notes: ["by bob"] }));
  });

  it("gets nothing of what waits", async () => {
    const { api, errors, type } = await open({ throttleMs: 5 });
    type("by alice");
    api.setOptions({ storage: on(others) });
    await settle(15);
    expect(saved("a")).toEqual({ notes: ["by alice"] });
    expect(stateIn(others)).toEqual({ notes: ["by bob"] });
    expect(errors).toEqual([]);
  });

  it("gets nothing of a save that is tried again", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full(() => isFull),
      retryWrite: tryAgain,
    });
    await settle();
    type("by alice");
    api.setOptions({ storage: on(others) });
    isFull = false;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by alice"] });
    expect(stateIn(others)).toEqual({ notes: ["by bob"] });
  });

  it("loses nothing to a load of the old one that finds something too old", async () => {
    save("a", { notes: ["old"] }, 1, 1);
    const { api } = await open({
      backend: createSlow().backend,
      maxAge: 60_000,
    });
    api.setOptions({ storage: on(others) });
    await settle(20);
    expect(memory.getItem("a")).toBeNull();
    expect(stateIn(others)).toEqual({ notes: ["by bob"] });
  });

  it("gets nothing of what the old one had to `migrate`", async () => {
    save("a", { notes: ["by alice"] }, 0);
    const { api } = await open({
      migrate: async (state) => {
        await settle(10);
        return state as Notes;
      },
    });
    api.setOptions({ storage: on(others) });
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
    expect(stateIn(others)).toEqual({ notes: ["by bob"] });
  });

  it("doesn’t show an unfinished save of the first one, also after a guest", async () => {
    const guests = new MemoryStorage();
    const { api, source, type } = await open({ backend: slowReads(1, 20) });
    await api.flush();
    type("by alice");
    api.setOptions({ name: "guest", storage: on(guests) });
    await api.rehydrate();
    api.setOptions({ name: "a", storage: on(others) });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["by bob"] });
    type("too");
    await settle(30);
    expect(saved("a")).toEqual({ notes: ["by alice"] });
    expect(stateIn(others)).toEqual({ notes: ["by bob", "too"] });
  });

  it("is the same one in a wrapper with its `raw`, so an unfinished save goes on there", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full(() => isFull),
      retryWrite: tryAgain,
      throttleMs: 1,
    });
    await settle();
    type("x");
    await settle(3);
    const own = api.getOptions().storage!;
    api.setOptions({ storage: { ...own, raw: own.raw } });
    isFull = false;
    expect(await api.flush()).toBe(true);
    expect(saved("a")).toEqual({ notes: ["x"] });
  });
});

describe("a wrapper around the storage", () => {
  it("is no other place, so a waiting change goes on waiting", async () => {
    const { api, type } = await open({ throttleMs: 1000 });
    type("x");
    const own = api.getOptions().storage!;
    let saves = 0;
    api.setOptions({
      storage: {
        ...own,
        setItem(name, value) {
          saves++;
          return own.setItem(name, value);
        },
      },
    });
    expect(memory.getItem("a")).toBeNull();
    expect(await api.flush()).toBe(true);
    expect(saves).toBe(1);
  });
});

describe("what has begun", () => {
  it("is loaded with the options of now, but those of the leaving in a place that was left", async () => {
    for (const isLeft of [false, true]) {
      save("a", { notes: ["x"] }, 1, Date.now() - 500);
      const { api, source } = await open({
        backend: createSlow().backend,
        maxAge: 60_000,
      });
      api.setOptions({ name: isLeft ? "b" : "a", maxAge: 1 });
      await settle(20);
      expect(source.getState()).toEqual({ notes: isLeft ? ["x"] : [] });
      expect(saved("a")).toEqual(isLeft ? { notes: ["x"] } : undefined);
    }
  });

  it("is migrated by a `version` that comes right after the start", async () => {
    save("a", { list: ["apple"] });
    const { api, source, type } = await open();
    void api.rehydrate();
    api.setOptions({
      migrate: (state) => ({ notes: (state as { list: string[] }).list }),
      version: 2,
    });
    await api.flush();
    expect(source.getState().notes).toEqual(["apple"]);
    type("pear");
    expect(JSON.parse(memory.getItem("a")!)).toMatchObject({
      state: { notes: ["apple", "pear"] },
      version: 2,
    });
  });

  it("is migrated again when the `version` changes meanwhile, and saved with that one", async () => {
    save("a", { notes: ["x"] }, 0);
    const { api, source } = await open({
      migrate: async () => {
        await settle(10);
        return { notes: ["for version 1"] };
      },
    });
    api.setOptions({
      migrate: (_, from) => ({ notes: [`from ${from} for version 2`] }),
      version: 2,
    });
    await settle(20);
    expect(source.getState().notes).toEqual(["from 0 for version 2"]);
    expect(JSON.parse(memory.getItem("a")!)).toMatchObject({
      state: { notes: ["from 0 for version 2"] },
      version: 2,
    });
  });

  it("saves the state that was taken with its own version, and what waits with the one of then", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full(() => isFull),
      retryWrite: tryAgain,
    });
    await settle();
    type("x");
    api.setOptions({ throttleMs: 5, version: 2 });
    isFull = false;
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
    type("y");
    api.setOptions({ version: 3 });
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(3);
  });
});

describe("a name that comes back", () => {
  it("still has what was being saved, when the storage answers with what was there before", async () => {
    save("a", { notes: ["old"] });
    const { api, source, type } = await open({ backend: slowReads(10, 5) });
    await api.flush();
    type("typed");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["old", "typed"] });
    type("more");
    await api.flush();
    expect(saved("a")).toEqual({ notes: ["old", "typed", "more"] });
  });

  it("still has it with an encrypted storage", async () => {
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    const { api, source, type } = await open({
      backend: createEncryptedStorage(() => memory, { key }),
    });
    await api.flush();
    type("old");
    await api.flush();
    type("typed");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["old", "typed"] });
    await api.flush();
  });

  it("still has it when it is loaded twice", async () => {
    save("a", { notes: ["old"] });
    const { api, source, type } = await open({ backend: slowReads(1, 30) });
    await api.flush();
    type("typed");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["old", "typed"] });
    expect(await api.flush()).toBe(true);
  });

  it("doesn’t bring back what `skipPersist` or `clearStorage` is removing", async () => {
    const removals = [
      ({ source }: Awaited<ReturnType<typeof open>>) =>
        source.setState(() => ({ notes: [] })),
      ({ api, source }: Awaited<ReturnType<typeof open>>) => {
        const stop = api.onSaveStatus((status) => {
          if (status !== "saved") return;
          stop();
          api.setOptions({ name: "between" });
          source.setState(() => ({ notes: [] }));
        });
        void api.clearStorage();
      },
      ({ api, source }: Awaited<ReturnType<typeof open>>) => {
        void api.clearStorage();
        api.setOptions({ name: "between" });
        source.setState(() => ({ notes: [] }));
      },
    ];
    for (const remove of removals) {
      memory.clear();
      const all = await open({
        backend: slowReads(1, 10),
        skipPersist: ({ notes }) => notes.length === 0,
      });
      await all.api.flush();
      all.type("secret");
      await all.api.flush();
      all.type("more");
      remove(all);
      all.api.setOptions({ name: "b" });
      all.api.setOptions({ name: "a" });
      await all.api.rehydrate();
      expect(all.source.getState()).toEqual({ notes: [] });
      await settle(30);
      expect(memory.getItem("a")).toBeNull();
    }
  });

  it("gives `toPlain` the state only", async () => {
    const seen: unknown[] = [];
    const source = createMockSource<Notes>({ notes: [] });
    let isFull = true;
    const { api, errors, type } = await open({
      backend: full((name) => isFull && name === "a"),
      retryWrite: tryAgain,
      source: {
        ...source,
        toPlain: (slice) => {
          seen.push(slice);
          const { notes } = slice as unknown as Notes;
          return { ...slice, notes: [...notes] };
        },
      },
    });
    await settle();
    type("typed");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["typed"] });
    expect(errors).toEqual([]);
    expect(seen.every((slice) => !("state" in (slice as object)))).toBe(true);
    isFull = false;
    expect(await api.flush()).toBe(true);
  });

  it("isn’t `failed` because of a retry that a later save has replaced", async () => {
    let isFull = false;
    const { api, type } = await open({
      backend: full(() => isFull),
      retryWrite: async ({ state }) => {
        await settle(20);
        return state;
      },
    });
    await settle();
    isFull = true;
    type("1");
    isFull = false;
    type("2");
    expect(api.getSaveStatus()).toBe("saved");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    api.setOptions({ name: "a" });
    await api.rehydrate();
    await settle(30);
    expect(api.getSaveStatus()).toBe("saved");
    expect(await api.flush()).toBe(true);
  });

  it("has nothing of a retry that a reload has ended", async () => {
    save("a", { notes: ["old"] });
    const { api, source, type } = await open({
      backend: full((name) => name === "a"),
      retryWrite: async ({ state }) => {
        await settle(20);
        return state;
      },
    });
    await settle();
    type("typed");
    await api.rehydrate();
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: [] }));
    api.setOptions({ name: "a" });
    expect(api.getSaveStatus()).not.toBe("saving");
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["old"] });
  });

  it("isn’t replaced by the state of another one before it is loaded", async () => {
    const { api, source, type } = await open({ backend: slowReads(5, 30) });
    await api.flush();
    type("by a");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    void api.rehydrate();
    type("too early");
    api.setOptions({ name: "c" });
    await settle(50);
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("starts anew with another `version`", async () => {
    let outdated = 0;
    let isFull = true;
    const { api, source, type } = await open({
      backend: full((name) => isFull && name === "a"),
      migrate: (state) => state as Notes,
      onOutdated: () => outdated++,
      retryWrite: async ({ state }) => {
        await settle(20);
        return state;
      },
    });
    await settle();
    type("typed");
    api.setOptions({ name: "b", version: 2 });
    // An app that starts with newer data goes on, as after a rollback.
    save("a", { notes: ["newer"] }, 3, Date.now());
    api.setOptions({ name: "a" });
    isFull = false;
    await api.rehydrate();
    expect(outdated).toBe(0);
    expect(source.getState()).toEqual({ notes: ["typed"] });
  });

  it("stops when a newer version has saved there meanwhile", async () => {
    let isFull = true;
    let outdated = 0;
    const { api, type } = await open({
      backend: full((name) => isFull && name === "a"),
      onOutdated: () => outdated++,
      retryWrite: async ({ state }) => {
        await settle(20);
        return state;
      },
    });
    await settle();
    type("typed");
    api.setOptions({ name: "b" });
    save("a", { notes: ["newer"] }, 2, Date.now());
    api.setOptions({ name: "a" });
    await api.rehydrate();
    isFull = false;
    await settle(40);
    expect(outdated).toBe(1);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(2);
  });
});

describe("what was saved on leaving", () => {
  it("isn’t deleted by a load that found something too old", async () => {
    const { api, type } = await open({
      backend: slowReads(10),
      maxAge: 30,
    });
    await api.flush();
    type("x");
    await api.flush();
    await settle(40);
    void api.rehydrate();
    await settle(14);
    type("typed");
    api.setOptions({ name: "b" });
    await settle(40);
    expect(saved("a")).toEqual({ notes: ["x", "typed"] });
  });

  it("isn’t replaced by the result of `migrate`, in the storage or in memory", async () => {
    const { api, source, type } = await open({
      migrate: async (state) => {
        await settle(10);
        return state as Notes;
      },
    });
    save("a", { notes: ["by an old tab"] }, 0);
    void api.rehydrate();
    type("typed");
    await settle();
    api.setOptions({ name: "b" });
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["typed"] });
    expect(source.getState()).toEqual({ notes: ["typed"] });
  });

  it("is there for a name that was only saved, and never loaded", async () => {
    const { api, type } = await open({ backend: slowReads(5) });
    await api.flush();
    api.setOptions({ name: "b" });
    type("1");
    void api.rehydrate();
    type("2");
    api.setOptions({ name: "c" });
    await settle(20);
    expect(saved("b")).toEqual({ notes: ["1", "2"] });
  });

  it("isn’t replaced by a slow `migrate` when a newer version has saved since", async () => {
    let outdated = 0;
    save("a", { notes: ["old"] }, 0);
    const { api } = await open({
      migrate: async (state) => {
        await settle(10);
        return state as Notes;
      },
      onOutdated: () => outdated++,
    });
    api.setOptions({ name: "b" });
    save("a", { notes: ["newer"] }, 2, Date.now());
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(2);
    expect(outdated).toBe(1);
  });

  it("has what a listener of the status changes in answer to it", async () => {
    const { api, source, type } = await open({ throttleMs: 5 });
    api.onSaveStatus((status) => {
      if (status === "saved" && !source.getState().theme)
        source.setState((all) => ({ ...all, theme: "just saved" }));
    });
    type("typed");
    api.setOptions({ name: "b" });
    await settle(15);
    expect(saved("a")).toEqual({ notes: ["typed"], theme: "just saved" });
  });

  it("is for the name of the change when a listener of `saving` sets another one", async () => {
    save("b", { notes: ["by b"] });
    const { api, type } = await open({ throttleMs: 5 });
    const stop = api.onSaveStatus(() => {
      stop();
      api.setOptions({ name: "b" });
    });
    type("typed");
    await settle(15);
    expect(saved("a")).toEqual({ notes: ["typed"] });
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  it("counts as `failed` when `onError` throws, too", async () => {
    const { api, type } = await open({
      backend: full(() => true),
      onError: (error) => {
        throw error;
      },
    });
    await settle();
    expect(() => type("1")).toThrow("full");
    expect(api.getSaveStatus()).toBe("failed");
    expect(await api.flush()).toBe(false);
  });

  it("doesn’t end saving when `onError` throws, and the name changes anyway", async () => {
    let isFull = true;
    const { api, type } = await open({
      backend: full(() => isFull),
      onError: (error) => {
        throw error;
      },
      throttleMs: 5,
    });
    await settle();
    type("1");
    expect(() => api.setOptions({ name: "b" })).toThrow("full");
    expect(api.getOptions().name).toBe("b");
    isFull = false;
    type("2");
    await settle(15);
    expect(saved("b")).toEqual({ notes: ["1", "2"] });
    expect(await api.flush()).toBe(true);
  });
});

it("waits for the load that `onError` of a failed one starts, before it saves", async () => {
  save("b", { notes: ["by b"] });
  const { backend } = createSlow();
  const { api, source, type } = await open({
    backend: {
      ...backend,
      getItem: (name) =>
        name === "a"
          ? Promise.reject(new Error("gone"))
          : backend.getItem(name),
    },
    onError: () => {
      api.setOptions({ name: "b" });
      void api.rehydrate();
    },
    skipHydration: true,
  });
  await api.rehydrate();
  expect(api.hasHydrated()).toBe(false);
  type("too early");
  await api.flush();
  expect(source.getState()).toEqual({ notes: ["by b"] });
  expect(saved("b")).toEqual({ notes: ["by b"] });
});

describe("a save that goes on under a name that was left", () => {
  const leave = async (options: Parameters<typeof open>[0] = {}) => {
    const state = { isFull: true };
    const all = await open({
      backend: full((name) => state.isFull && name === "a"),
      retryWrite: tryAgain,
      ...options,
    });
    await settle();
    all.type("typed");
    all.api.setOptions({ name: "b" });
    return { ...all, free: () => (state.isFull = false) };
  };

  it("doesn’t replace what a newer version has saved there", async () => {
    const heard: string[] = [];
    const { api, free } = await leave({
      onOutdated: () => heard.push("outdated"),
    });
    save("a", { notes: ["newer"] }, 2, Date.now());
    free();
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(2);
    expect(heard).toEqual(["outdated"]);
    expect(api.getSaveStatus()).toBe("failed");
  });

  it("only gives up there when this app has a newer version by now itself", async () => {
    const { api, errors, free, type } = await leave();
    api.setOptions({ version: 2 });
    save("a", { notes: ["newer"] }, 2, Date.now());
    free();
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(2);
    expect(errors).toHaveLength(1);
    expect(errors[0]).toStartWith("a write:");
    type("on");
    expect(saved("b")).toEqual({ notes: ["typed", "on"] });
  });

  it("is over after `clearAll` and `destroy`, but not after `clearStorage`", async () => {
    for (const how of ["clearAll", "destroy", "clearStorage"] as const) {
      memory.clear();
      const registry = createPersistRegistry();
      const { api, free } = await leave({ registry });
      if (how === "clearAll") await registry.clearAll();
      else await api[how]();
      free();
      await settle(20);
      expect(saved("a")).toEqual(
        how === "clearStorage" ? { notes: ["typed"] } : undefined,
      );
      api.destroy();
    }
  });

  it("is done at once when a listener of the end of a load calls `destroy`", async () => {
    let hook = () => {};
    const { api, type } = await open({
      backend: slowReads(2),
      onRehydrateStorage: () => () => hook(),
    });
    await api.flush();
    void api.rehydrate();
    type("typed");
    hook = api.destroy;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["typed"] });
  });

  it("is over after `destroy`, also when `onError` throws in it", async () => {
    let hasFailed = false;
    const { api, free, type } = await leave({
      onError: (error) => {
        hasFailed = true;
        throw error;
      },
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
      partialize: (state) => {
        if (state.notes.includes("bad")) throw new Error("bad");
        return state;
      },
      throttleMs: 1,
    });
    await settle(2);
    type("bad");
    expect(() => api.destroy()).toThrow("bad");
    expect(hasFailed).toBe(true);
    free();
    await settle(20);
    expect(saved("a")).toBeUndefined();
  });

  it("doesn’t bring back on leaving what `clearStorage` removed during a load", async () => {
    save("a", { notes: ["x"] });
    const { api, type } = await open({ backend: slowReads(5) });
    await api.flush();
    void api.rehydrate();
    type("typed");
    void api.clearStorage();
    api.setOptions({ name: "b" });
    await settle(20);
    expect(memory.getItem("a")).toBeNull();
  });

  it("doesn’t bring back at the end of a load what `clearStorage` removed", async () => {
    save("a", { notes: ["x"] });
    const { api, type } = await open({ backend: slowReads(5) });
    await api.flush();
    void api.rehydrate();
    type("typed");
    void api.clearStorage();
    await settle(30);
    expect(memory.getItem("a")).toBeNull();
    expect(api.getSaveStatus()).toBe("saved");
    type("later");
    await api.flush();
    expect(saved("a")?.notes).toContain("later");
  });

  it("still saves on leaving what was typed after that `clearStorage`", async () => {
    const { api, type } = await open({
      backend: slowReads(5),
      throttleMs: 1000,
    });
    await api.flush();
    void api.rehydrate();
    type("cleared");
    void api.clearStorage();
    api.setOptions({ name: "b" });
    await api.rehydrate();
    type("typed");
    // It waits for the timer, and then for this load.
    void api.rehydrate();
    api.setOptions({ name: "c" });
    await settle(20);
    expect(saved("b")?.notes).toContain("typed");
  });

  it("doesn’t come back after `clearAll` from a store that tells its changes later", async () => {
    for (const isNext of [false, true]) {
      memory.clear();
      const source = createMockSource<Notes>({ notes: [] });
      const registry = createPersistRegistry();
      const { api, type } = await open({
        registry,
        source: {
          ...source,
          subscribe: (listener) =>
            source.subscribe(() => queueMicrotask(listener)),
        },
      });
      type("x");
      await settle();
      expect(saved("a")).toEqual({ notes: ["x"] });
      type("bye");
      const cleared = registry.clearAll();
      if (isNext) api.setOptions({ name: "b" });
      await cleared;
      await settle();
      expect(memory.getItem("a")).toBeNull();
    }
  });

  it("is over when `clearAll` is done, also for a store that follows another one later", async () => {
    for (const backend of [memory, slowReads(1, 10)]) {
      const registry = createPersistRegistry();
      const { api, source, type } = await open({ backend, registry });
      await api.flush();
      type("x");
      await api.flush();
      const cleared = registry.clearAll();
      void Promise.resolve()
        .then(() => {})
        .then(() => source.setState((all) => ({ ...all, theme: "dark" })));
      await cleared;
      await settle(30);
      expect(memory.getItem("a")).toBeNull();
      type("later");
      await api.flush();
      expect(saved("a")?.notes).toContain("later");
      api.destroy();
      memory.clear();
    }
  });

  it("comes to an end when a listener answers each `clearAll` with a change", async () => {
    const registry = createPersistRegistry();
    const { api, type } = await open({ registry });
    let changes = 0;
    api.onSaveStatus((status) => {
      if (status === "saved") type(`${++changes}`);
    });
    type("x");
    await registry.clearAll();
    expect(changes).toBeLessThan(50);
    api.destroy();
  });

  it("doesn’t take along what the next one saves, when `clearAll` is slow", async () => {
    const registry = createPersistRegistry();
    const { api, source, type } = await open({
      backend: slowReads(1, 20),
      registry,
    });
    await api.flush();
    type("by a");
    await api.flush();
    const cleared = registry.clearAll();
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: [] }));
    api.setOptions({ name: "a" });
    await api.rehydrate();
    type("by the next one");
    await cleared;
    await api.flush();
    expect(saved("a")).toEqual({ notes: ["by the next one"] });
  });

  it("isn’t taken for the next name by a `clearAll` right before it", async () => {
    save("a", { notes: ["by a"] });
    save("b", { notes: ["by b"] });
    const registry = createPersistRegistry();
    const { api } = await open({ registry });
    void registry.clearAll();
    api.setOptions({ name: "b" });
    await settle();
    expect(memory.getItem("a")).toBeNull();
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  it("isn’t begun by another name after `destroy`", async () => {
    save("a", { notes: ["x"] });
    const { api, type } = await open({ backend: slowReads(10) });
    await api.flush();
    void api.rehydrate();
    type("typed");
    api.destroy();
    api.setOptions({ name: "b" });
    await settle(30);
    expect(saved("a")).toEqual({ notes: ["x"] });
    expect(saved("b")).toBeUndefined();
  });
});

describe("a change of something that isn’t saved", () => {
  type All = Notes & { menu?: number };
  /** `isLater`: tells a change a moment later, as Valtio and Vue do. */
  const openMenu = async (
    options: Parameters<typeof open>[0] = {},
    isLater = false,
  ) => {
    const inner = createMockSource<Notes>({ notes: [] });
    const all = await open({
      partialize: ({ notes, theme }) => ({ notes, theme }),
      source: {
        ...inner,
        ...(isLater && { readNow: (read: () => unknown) => read() }),
        subscribe: (listener) =>
          inner.subscribe(() =>
            isLater ? queueMicrotask(listener) : listener(),
          ),
      },
      ...options,
    });
    let menu = 0;
    const touch = () =>
      all.source.setState((state): All => ({ ...state, menu: ++menu }));
    return { ...all, touch };
  };
  /** Writes down each write. `isFull` decides when it ends. */
  const createLog = (ms = 0) => {
    const log: string[] = [];
    let failures = 0;
    const slow = slowReads(1, ms);
    const backend: StateStorage = {
      ...slow,
      async setItem(name, raw) {
        log.push(name);
        const isBad = failures-- > 0;
        if (!isBad) return slow.setItem(name, raw);
        await settle(ms);
        throw new Error("busy");
      },
    };
    return { backend, fail: (times: number) => (failures = times), log };
  };

  it("doesn’t end a save that is tried again", async () => {
    const { backend, fail, log } = createLog(15);
    const { api, touch, type } = await openMenu({
      backend,
      retryWrite: tryAgain,
      throttleMs: 5,
    });
    await api.flush();
    fail(1);
    type("typed");
    await settle(10);
    touch();
    await settle(60);
    expect(saved("a")?.notes).toEqual(["typed"]);
    expect(api.getSaveStatus()).toBe("saved");
    expect(log).toEqual(["a", "a"]);
  });

  it("doesn’t end it either after the app came back to that name", async () => {
    const { backend, fail } = createLog(40);
    const { api, touch, type } = await openMenu({
      backend,
      retryWrite: tryAgain,
      throttleMs: 5,
    });
    await api.flush();
    fail(1);
    type("typed");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    await settle();
    touch();
    // The look at the storage ends with this, so it can't put anything right.
    api.setOptions({ name: "c" });
    await settle(120);
    expect(saved("a")?.notes).toEqual(["typed"]);
  });

  it("says `saving` until the save is through that a load began with", async () => {
    const { backend, fail } = createLog(20);
    const { api, touch, type } = await openMenu({
      backend,
      retryWrite: tryAgain,
    });
    await api.flush();
    fail(1);
    type("typed");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    await settle();
    touch();
    expect(api.getSaveStatus()).toBe("saving");
    await api.flush();
    expect(api.getSaveStatus()).toBe("saved");
    expect(saved("a")?.notes).toEqual(["typed"]);
  });

  it("doesn’t save a store that is emptied after `destroy`", async () => {
    const { api, source, touch, type } = await openMenu({
      backend: slowReads(2),
      maxAge: 1000,
    });
    await api.flush();
    type("x");
    await api.flush();
    // With `maxAge`, a change of anything renews the time after 10 ms.
    await settle(30);
    touch();
    api.destroy();
    source.setState(() => ({ notes: [] }));
    await settle(30);
    expect(saved("a")?.notes).toEqual(["x"]);
  });

  it("doesn’t save the state under the next name for an entry that is gone", async () => {
    const { api, touch, type } = await openMenu({ backend: slowReads(2) });
    await api.flush();
    type("x");
    await api.flush();
    memory.removeItem("a");
    touch();
    api.setOptions({ name: "b" });
    await settle(30);
    expect(saved("a")).toBeUndefined();
    expect(saved("b")).toBeUndefined();
  });

  it("isn’t a real change that a store tells only when a load is over", async () => {
    // One of these comes right before the load goes into the store.
    for (let wait = 0; wait < 8; wait++) {
      save("a", { notes: ["x"] });
      const { api, source } = await openMenu({}, true);
      const loaded = api.rehydrate();
      for (let i = 0; i < wait; i++) await Promise.resolve();
      source.setState((all) => ({ ...all, theme: "dark" }));
      await loaded;
      await settle();
      expect(saved("a")).toEqual({ notes: ["x"], theme: "dark" });
      api.destroy();
    }
  });

  it("saves the state again while a removal is still on its way", async () => {
    const { api, touch, type } = await openMenu({ backend: slowReads(1, 20) });
    await api.flush();
    type("x");
    await api.flush();
    void api.clearStorage();
    await settle(1);
    touch();
    await settle(60);
    expect(saved("a")?.notes).toEqual(["x"]);
  });

  it("goes with `clearAll` while that runs", async () => {
    for (const throttleMs of [undefined, 5]) {
      for (const backend of [memory, slowReads(8, 2)]) {
        const registry = createPersistRegistry();
        const { api, touch, type } = await openMenu({
          backend,
          registry,
          throttleMs,
        });
        await api.flush();
        type("x");
        await api.flush();
        const cleared = registry.clearAll();
        await Promise.resolve();
        touch();
        await cleared;
        await settle(30);
        expect(memory.getItem("a")).toBeNull();
        // Nor does one after that bring anything back.
        touch();
        await api.flush();
        await settle(30);
        expect(memory.getItem("a")).toBeNull();
        type("later");
        await api.flush();
        expect(saved("a")?.notes).toEqual(["x", "later"]);
        api.destroy();
        memory.clear();
      }
    }
  });

  it("is saved after a clear that has ended the save which a load began with", async () => {
    const { api, touch, type } = await openMenu({ backend: slowReads(5, 20) });
    await api.flush();
    type("x");
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    const loaded = api.rehydrate();
    void api.clearStorage();
    await loaded;
    // Until the save and the removal are through.
    await settle(40);
    touch();
    expect(await api.flush()).toBe(true);
    expect(saved("a")?.notes).toEqual(["x"]);
  });

  it("isn’t waiting while a place loads", async () => {
    save("a", { notes: ["x"] });
    const { api, touch, type } = await openMenu({ backend: slowReads(10) });
    const seen: string[] = [];
    api.onSaveStatus((status) => seen.push(status));
    touch();
    api.setOptions({ name: "b" });
    expect(seen).toEqual([]);
    await api.rehydrate();
    type("typed");
    await api.flush();
    expect(saved("b")?.notes).toEqual(["typed"]);
  });

  it("saves the state under the next name, if nothing is there", async () => {
    const { api, touch, type } = await openMenu();
    type("typed");
    api.setOptions({ name: "b" });
    await api.rehydrate();
    expect(saved("b")).toBeUndefined();
    touch();
    expect(saved("b")).toEqual({ notes: ["typed"] });
  });

  it("writes nothing over what was loaded from a save on its way, unless that fails", async () => {
    for (const isFailing of [false, true]) {
      const { backend, fail, log } = createLog(10);
      const { api, source, touch, type } = await openMenu({ backend });
      await api.flush();
      if (isFailing) fail(1);
      type("typed");
      api.setOptions({ name: "b" });
      source.setState(() => ({ notes: [] }));
      api.setOptions({ name: "a" });
      await api.rehydrate();
      expect(source.getState().notes).toEqual(["typed"]);
      await settle(30);
      log.length = 0;
      touch();
      await settle(30);
      expect(log).toEqual(isFailing ? ["a"] : []);
      expect(saved("a")).toEqual({ notes: ["typed"] });
      api.destroy();
      memory.clear();
    }
  });

  it("isn’t a real change that a store tells after the name has changed", async () => {
    const { api, type } = await openMenu({}, true);
    type("by a");
    api.setOptions({ name: "b" });
    await settle();
    expect(saved("a")?.notes).toEqual(["by a"]);
    expect(saved("b")).toBeUndefined();
  });

  it("isn’t one that comes after a save which has failed at once", async () => {
    let isFull = false;
    const { api, type } = await openMenu(
      { backend: full(() => isFull), retryWrite: tryAgain },
      true,
    );
    isFull = true;
    type("one");
    await settle(1);
    isFull = false;
    await settle(20);
    expect(saved("a")?.notes).toEqual(["one"]);
    type("two");
    api.setOptions({ name: "b" });
    await settle();
    expect(saved("a")?.notes).toEqual(["one", "two"]);
    expect(saved("b")).toBeUndefined();
  });

  it("doesn’t save what was typed before the first load began", async () => {
    let removals = 0;
    const { api, touch, type } = await openMenu({
      backend: { ...slowReads(1), removeItem: () => void removals++ },
      skipHydration: true,
      skipPersist: ({ notes }) => notes.length === 1,
    });
    type("one");
    await api.rehydrate();
    type("two");
    await api.flush();
    expect(removals).toBe(0);
    expect(saved("a")?.notes).toEqual(["one", "two"]);
    touch();
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("saves again what is on its way when a change in between has ended its retry", async () => {
    const { backend, fail } = createLog(15);
    const { api, source } = await openMenu({
      backend,
      retryWrite: tryAgain,
      throttleMs: 5,
    });
    await api.flush();
    fail(1);
    source.setState(() => ({ notes: ["one"] }));
    await settle(10);
    source.setState(() => ({ notes: ["two"] }));
    source.setState(() => ({ notes: ["one"] }));
    await settle(60);
    expect(saved("a")?.notes).toEqual(["one"]);
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("leaves a save on its way that another load has overtaken", async () => {
    save("a", { notes: ["old"] });
    const { api, source, touch, type } = await openMenu({
      backend: slowReads(1, 40),
    });
    await api.flush();
    type("new");
    await api.rehydrate();
    expect(source.getState().notes).toEqual(["old"]);
    await settle();
    touch();
    await settle();
    api.setOptions({ name: "b" });
    api.setOptions({ name: "a" });
    await api.rehydrate();
    expect(source.getState().notes).toEqual(["old", "new"]);
  });

  it("isn’t a new `version` either: leaving saves no old shape with its number", async () => {
    save("a", { notes: ["x"] });
    const { api } = await openMenu();
    api.setOptions({ version: 2, migrate: (state) => state as Notes });
    api.setOptions({ name: "b" });
    await settle();
    expect(JSON.parse(memory.getItem("a")!).version).toBe(1);
  });
});
