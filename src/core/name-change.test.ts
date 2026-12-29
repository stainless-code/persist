import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import { createStorage, jsonCodec, persistSource } from "./persist-core";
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
afterEach(() => {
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
