import { afterEach, beforeEach, describe, expect, it } from "bun:test";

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

/** The empty state, put into the store as an app does. */
const emptyOf =
  ({ source }: { source: PersistableSource<Notes> }) =>
  () =>
    source.setState(() => ({ notes: [] }));

describe("switchTo", () => {
  it("shows the next user, and nothing of the last one", async () => {
    save("b", { theme: "dark" });
    const all = await open();
    const { api, source, type } = all;
    source.setState((state) => ({ ...state, theme: "blue", secret: "of a" }));
    type("by a");
    await api.switchTo("b", emptyOf(all));
    expect(source.getState()).toEqual({ notes: [], theme: "dark" });
    expect(api.getOptions().name).toBe("b");
    expect(api.hasHydrated()).toBe(true);
    await api.switchTo("a", emptyOf(all));
    expect(source.getState()).toEqual({
      notes: ["by a"],
      theme: "blue",
      secret: "of a",
    });
  });

  it("saves nothing by itself, also with `throttleMs` and `skipPersist`", async () => {
    for (const options of [
      {},
      { throttleMs: 1 },
      { skipPersist: ({ notes }: Notes) => notes.length === 0 },
    ]) {
      const all = await open(options);
      all.type("by a");
      save("c", { theme: "dark" });
      const raw = memory.getItem("c");
      await all.api.switchTo("b", emptyOf(all));
      await settle();
      expect(memory.getItem("b")).toBeNull();
      expect(all.api.getSaveStatus()).toBe("saved");
      await all.api.switchTo("c", emptyOf(all));
      await settle();
      expect(memory.getItem("c")).toBe(raw);
      all.type("by c");
      await settle();
      expect(saved("c")).toEqual({ theme: "dark", notes: ["by c"] });
      expect(saved("a")).toEqual({ notes: ["by a"] });
      all.api.destroy();
      memory.clear();
    }
  });

  it("saves what still waits, and doesn’t wait for a storage that never ends", async () => {
    const written: string[] = [];
    save("b", { notes: ["old b"] });
    const all = await open({
      backend: {
        ...full(() => false),
        setItem(name, raw) {
          written.push(`${name} ${JSON.parse(raw).state.notes.join()}`);
          return name === "a" ? new Promise(() => {}) : undefined;
        },
      },
      throttleMs: 1000,
    });
    await settle();
    all.type("by a");
    await all.api.switchTo("b", emptyOf(all));
    expect(written).toEqual(["a by a"]);
    expect(all.source.getState()).toEqual({ notes: ["old b"] });
    expect(all.api.getSaveStatus()).toBe("saved");
    all.type("by b");
    expect(await all.api.flush()).toBe(true);
    expect(written).toEqual(["a by a", "b old b,by b"]);
  });

  it("lets a `retryWrite` of the last user go on, and brings it back with them", async () => {
    let isFull = true;
    const all = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: tryAgain,
    });
    await settle();
    all.type("by a");
    await all.api.switchTo("b", emptyOf(all));
    all.type("by b");
    await all.api.switchTo("a", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["by a"] });
    expect(all.api.getSaveStatus()).toBe("saving");
    await all.api.switchTo("b", emptyOf(all));
    isFull = false;
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toEqual({ notes: ["by b"] });
    expect(all.source.getState()).toEqual({ notes: ["by b"] });
  });

  it("writes nothing after `destroy`, also when the last save had failed", async () => {
    let isFull = true;
    const all = await open({ backend: full(() => isFull) });
    await settle();
    all.type("by a");
    all.api.destroy();
    isFull = false;
    expect(all.api.switchTo("b", emptyOf(all))).rejects.toThrow("`destroy`");
    await settle();
    expect(saved("a")).toBeUndefined();
  });

  it("writes nothing after a change of something that isn’t saved", async () => {
    let writes = 0;
    const all = await open({
      backend: {
        ...full(() => false),
        setItem(name, raw) {
          writes++;
          memory.setItem(name, raw);
        },
      },
      partialize: ({ notes }) => ({ notes }),
    });
    all.type("by a");
    all.source.setState((state) => ({ ...state, secret: "token" }));
    expect(writes).toBe(1);
    await all.api.switchTo("b", emptyOf(all));
    all.source.setState((state) => ({ ...state, secret: "token of b" }));
    await all.api.switchTo("a", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["by a"] });
    // Only the start of the next user, with the first change of anything.
    expect(writes).toBe(2);
  });

  it("tries a save that has failed once more, as the state goes", async () => {
    let isFull = true;
    const all = await open({ backend: full(() => isFull) });
    await settle();
    all.type("by a");
    expect(all.api.getSaveStatus()).toBe("failed");
    isFull = false;
    await all.api.switchTo("b", emptyOf(all));
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(all.api.getSaveStatus()).toBe("saved");
  });

  it("doesn’t try that again for a state that came from the storage", async () => {
    let tries = 0;
    const all = await open({
      backend: full(() => ++tries > 0),
    });
    await settle();
    all.type("by a");
    await all.api.switchTo("a", emptyOf(all));
    expect(tries).toBe(2);
    await all.api.switchTo("b", emptyOf(all));
    expect(tries).toBe(2);
  });

  it("goes on when saving fails, also when `onError` throws", async () => {
    const thrown: unknown[] = [];
    // Such an error has to come out somewhere, as an unhandled rejection.
    const { reject } = Promise;
    Promise.reject = ((error: unknown) => {
      thrown.push(error);
      return new Promise(() => {});
    }) as typeof reject;
    for (const isThrowing of [false, true]) {
      const names: string[] = [];
      const all = await open({
        backend: full((name) => name === "a"),
        onError: (error, { name }) => {
          names.push(name);
          if (isThrowing) throw error;
        },
        throttleMs: 5,
      });
      await settle();
      all.type("by a");
      await all.api.switchTo("b", emptyOf(all));
      expect(names).toEqual(["a"]);
      expect(all.source.getState()).toEqual({ notes: [] });
      expect(all.api.getSaveStatus()).toBe("saved");
      all.type("by b");
      expect(await all.api.flush()).toBe(true);
      expect(saved("b")).toEqual({ notes: ["by b"] });
      memory.clear();
    }
    Promise.reject = reject;
    expect(thrown).toHaveLength(1);
  });

  it("is loading from the call on, and tells it like `rehydrate`", async () => {
    save("b", { notes: ["old b"] });
    const all = await open({ backend: createSlow().backend });
    const { api, source, type } = all;
    await api.flush();
    type("by a");
    await api.flush();
    const heard: string[] = [];
    const say = (what: string) => (state: Notes) =>
      heard.push(`${what} ${api.hasHydrated()} ${state.notes.join()}`);
    api.onHydrate(say("start"));
    api.onFinishHydration(say("end"));
    source.subscribe(() => say("state")(source.getState()));
    const switched = api.switchTo("b", () => {
      expect(api.getOptions().name).toBe("b");
      emptyOf(all)();
    });
    expect(api.hasHydrated()).toBe(false);
    expect(source.getState().notes).toEqual(["by a"]);
    await switched;
    expect(heard).toEqual([
      "state false ",
      "start false ",
      "state false old b",
      "end true old b",
    ]);
  });

  it("saves nothing that is typed after the call for the last user", async () => {
    for (const throttleMs of [undefined, 5]) {
      const all = await open({ throttleMs });
      all.type("by a");
      const switched = all.api.switchTo("b", emptyOf(all));
      all.type("by nobody");
      await switched;
      await settle(15);
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(saved("b")).toBeUndefined();
      expect(all.source.getState()).toEqual({ notes: [] });
      memory.clear();
    }
  });

  it("saves that for nobody either when `setOptions` comes in between", async () => {
    const all = await open();
    all.type("by a");
    const switched = all.api.switchTo("b", emptyOf(all));
    all.type("by nobody");
    all.api.setOptions({ name: "c" });
    await switched;
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("c")).toBeUndefined();
    expect(all.api.getOptions().name).toBe("b");
  });

  it("keeps a change of a store that tells it later for the last user", async () => {
    for (const isLast of [true, false]) {
      const source = createMockSource<Notes>({ notes: [] });
      const all = await open({
        source: {
          ...source,
          subscribe: (listener) =>
            source.subscribe(() => queueMicrotask(listener)),
        },
      });
      if (!isLast) save("b", { notes: ["old b"] });
      const rawB = memory.getItem("b");
      all.type("by a");
      await all.api.switchTo("b", emptyOf(all));
      await settle();
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(source.state).toEqual({ notes: isLast ? [] : ["old b"] });
      if (isLast) expect(memory.getItem("b")).toBe(rawB);
      memory.clear();
    }
  });

  it("keeps what a listener of the last save changes in such a store", async () => {
    const source = createMockSource<Notes>({ notes: [] });
    const all = await open({
      source: {
        ...source,
        subscribe: (listener) =>
          source.subscribe(() => queueMicrotask(listener)),
      },
      throttleMs: 1000,
    });
    all.type("by a");
    await Promise.resolve();
    const stop = all.api.onSaveStatus((status) => {
      if (status !== "saved") return;
      stop();
      source.setState((state) => ({ ...state, theme: "just saved" }));
    });
    await all.api.switchTo("b", emptyOf(all));
    expect(saved("a")).toEqual({ notes: ["by a"], theme: "just saved" });
  });

  it("treats a change while it loads as at a normal start", async () => {
    save("b", { theme: "dark" });
    const all = await open({ backend: createSlow().backend });
    await all.api.flush();
    all.api.onHydrate(() => queueMicrotask(() => all.type("by b")));
    await all.api.switchTo("b", emptyOf(all));
    expect(await all.api.flush()).toBe(true);
    expect(saved("b")).toEqual({ notes: ["by b"], theme: "dark" });
    expect(saved("a")).toBeUndefined();
  });

  it("also when a listener makes it at once, in a store that changes in place", async () => {
    const state: Notes = { notes: [] };
    const listeners = new Set<() => void>();
    const change = (next: Partial<Notes>) => {
      Object.assign(state, next);
      for (const listener of listeners) listener();
    };
    const { api } = await open({
      source: {
        getState: () => state,
        setState: (updater) => change(updater(state)),
        subscribe: (listener) => {
          listeners.add(listener);
          return { unsubscribe: () => listeners.delete(listener) };
        },
        toPlain: (slice) => structuredClone(slice),
      },
    });
    api.onHydrate(() => change({ theme: "of b" }));
    await api.switchTo("b", () => change({ notes: [] }));
    expect(await api.flush()).toBe(true);
    expect(saved("b")).toEqual({ notes: [], theme: "of b" });
  });

  it("goes to the last one when calls overlap, and all of them end with it", async () => {
    save("b", { notes: ["old b"] });
    save("c", { notes: ["old c"] });
    const { asked, backend } = createSlow();
    const all = await open({ backend, throttleMs: 50 });
    const { api, source, type } = all;
    await api.flush();
    type("by a");
    const seen: string[] = [];
    const look = () =>
      seen.push(
        `${api.getOptions().name} ${api.hasHydrated()} ${source.getState().notes.join()}`,
      );
    let resets = 0;
    const reset = () => {
      resets++;
      emptyOf(all)();
    };
    await Promise.all([
      api.switchTo("b", reset).then(look),
      api.switchTo("c", reset).then(look),
    ]);
    expect(asked).not.toContain("get b");
    expect(resets).toBe(1);
    // And while the first one is loading already.
    const first = api.switchTo("b", reset).then(look);
    await settle(1);
    await Promise.all([first, api.switchTo("c", reset).then(look)]);
    expect(seen).toEqual(Array(4).fill("c true old c"));
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toEqual({ notes: ["old b"] });
  });

  it("loses nothing that was typed before the first load was over", async () => {
    save("a", { theme: "dark" });
    save("b", { theme: "blue" });
    const all = await open({ backend: createSlow(4).backend });
    all.type("by a");
    const toB = all.api.switchTo("b", emptyOf(all));
    all.type("by nobody");
    await settle(1);
    expect(all.source.getState()).toEqual({ notes: [] });
    all.type("by b");
    const toC = all.api.switchTo("c", emptyOf(all));
    await Promise.all([toB, toC]);
    await settle(60);
    expect(saved("a")).toEqual({ theme: "dark", notes: ["by a"] });
    expect(saved("b")).toEqual({ theme: "blue", notes: ["by b"] });
    expect(saved("c")).toBeUndefined();
    expect(all.source.getState()).toEqual({ notes: [] });
  });

  it("adds up what was typed in two such visits", async () => {
    const all = await open({
      backend: slowReads(10),
      merge: (persisted, now) => ({
        notes: [...(persisted as Notes).notes, ...now.notes],
      }),
    });
    save("a", { notes: ["old"] });
    all.type("1");
    void all.api.switchTo("b", emptyOf(all));
    await settle(1);
    void all.api.switchTo("a", emptyOf(all));
    await settle(1);
    all.type("2");
    const switched = all.api.switchTo("b", emptyOf(all));
    all.type("by nobody");
    await switched;
    await settle(40);
    expect(saved("a")).toEqual({ notes: ["old", "1", "2"] });
  });

  it("replaces no newer version with it", async () => {
    let outdated = 0;
    const all = await open({
      backend: slowReads(5),
      onOutdated: () => outdated++,
    });
    await all.api.flush();
    void all.api.switchTo("a", emptyOf(all));
    await settle(1);
    all.type("typed");
    save("a", { pages: 1 }, 2, Date.now());
    await all.api.switchTo("b", emptyOf(all));
    await settle(20);
    expect(JSON.parse(memory.getItem("a")!).version).toBe(2);
    expect(outdated).toBe(1);
  });

  it("brings that back when they return before it is saved", async () => {
    save("a", { theme: "dark" });
    const all = await open({ backend: slowReads(5, 30) });
    all.type("by a");
    void all.api.switchTo("b", emptyOf(all));
    await settle(1);
    await all.api.switchTo("a", emptyOf(all));
    expect(all.source.getState()).toEqual({ theme: "dark", notes: ["by a"] });
    expect(await all.api.flush()).toBe(true);
    expect(saved("a")).toEqual({ theme: "dark", notes: ["by a"] });
  });

  it("doesn’t replace what was saved meanwhile with it", async () => {
    save("a", { theme: "dark" });
    let isBroken = false;
    const all = await open({
      backend: slowReads(5),
      onRehydrateStorage: () => {
        if (isBroken) throw new Error("broken");
      },
    });
    all.type("early");
    isBroken = true;
    // It comes back, and its load fails at once. So the state is the empty one.
    await all.api.switchTo("a", emptyOf(all));
    all.type("late");
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["late"] });
  });

  it("finds an untold change also while such a visit is being saved", async () => {
    const source = createMockSource<Notes>({ notes: [] });
    const all = await open({
      backend: slowReads(5, 20),
      source: {
        ...source,
        subscribe: (listener) =>
          source.subscribe(() => queueMicrotask(listener)),
      },
    });
    all.source.setState((state) => ({ ...state, notes: ["one"] }));
    await settle(1);
    void all.api.switchTo("b", emptyOf(all));
    void all.api.switchTo("a", emptyOf(all));
    // The first visit is being saved now, and the second one still loads.
    await settle(7);
    expect(all.api.hasHydrated()).toBe(false);
    all.source.setState((state) => ({ ...state, theme: "two" }));
    await all.api.switchTo("b", emptyOf(all));
    await settle(60);
    expect(saved("a")).toEqual({ notes: ["one"], theme: "two" });
  });

  it("doesn’t do that to a change that is told later either", async () => {
    save("a", { theme: "dark" });
    let isBroken = false;
    const source = createMockSource<Notes>({ notes: [] });
    const all = await open({
      backend: slowReads(5),
      onRehydrateStorage: () => {
        if (isBroken) throw new Error("broken");
      },
      source: {
        ...source,
        subscribe: (listener) =>
          source.subscribe(() => queueMicrotask(listener)),
      },
    });
    all.type("early");
    await Promise.resolve();
    isBroken = true;
    await all.api.switchTo("a", emptyOf(all));
    all.type("late");
    await all.api.switchTo("b", emptyOf(all));
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["late"] });
  });

  it("replaces nothing when that first load fails, or finds a newer version", async () => {
    save("a", { theme: "dark" });
    let hasFailed = false;
    const all = await open({
      backend: {
        ...full(() => false),
        async getItem(name) {
          await settle(2);
          if (name === "a") throw new Error("broken");
          return memory.getItem(name);
        },
      },
      onError: (_, { name }) => (hasFailed ||= name === "a"),
    });
    all.type("by a");
    await all.api.switchTo("b", emptyOf(all));
    await settle(10);
    expect(hasFailed).toBe(true);
    expect(saved("a") as unknown).toEqual({ theme: "dark" });
  });

  it("writes nothing for the last user after `clearAll`, `clearStorage` and `destroy`", async () => {
    for (const how of ["clearAll", "clearStorage", "destroy"] as const) {
      const registry = createPersistRegistry();
      const all = await open({ backend: slowReads(5), registry });
      all.type("by a");
      if (how !== "clearAll") {
        void all.api[how]();
        const switched = all.api.switchTo("b", emptyOf(all));
        if (how === "destroy") expect(switched).rejects.toThrow("destroy");
        await switched.catch(() => {});
      } else {
        void all.api.switchTo("b", emptyOf(all));
        await settle(1);
        await registry.clearAll();
      }
      await settle(20);
      expect(memory.getItem("a")).toBeNull();
      memory.clear();
    }
  });

  it("still saves it when the store is destroyed meanwhile, but only once", async () => {
    save("a", { theme: "dark" });
    const all = await open({
      backend: slowReads(5),
      merge: (persisted, now) => {
        all.api.destroy();
        return { ...now, ...(persisted as Notes) };
      },
    });
    all.type("by a");
    expect(all.api.switchTo("b", emptyOf(all))).rejects.toThrow("`destroy`");
    await settle(20);
    expect(saved("a")).toEqual({ theme: "dark", notes: ["by a"] });
  });

  it("can be the first load, and says nothing of what was typed for nobody", async () => {
    save("b", { theme: "dark" });
    const all = await open({ skipHydration: true });
    all.type("of nobody");
    await all.api.switchTo("b", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: [], theme: "dark" });
    all.type("by b");
    expect(saved("b")).toEqual({ theme: "dark", notes: ["by b"] });
    expect(saved("a")).toBeUndefined();
  });

  it("rejects when `destroy` comes while the next user is loaded", async () => {
    save("b", { notes: ["by b"] });
    const all = await open({ backend: slowReads(5) });
    await all.api.flush();
    const switched = all.api.switchTo("b", emptyOf(all));
    await settle(2);
    all.api.destroy();
    expect(switched).rejects.toThrow("`destroy`");
    await settle(20);
    expect(all.source.getState()).toEqual({ notes: [] });
  });

  it("brings nobody back into the part of one that has switched", async () => {
    // As with one that somebody has forgotten to destroy.
    for (const backend of [memory, slowReads(3, 3)]) {
      const old = await open({ backend });
      const all = await open({ backend, source: old.source });
      await all.api.flush();
      all.type("by a");
      await Promise.all([old.api.flush(), all.api.flush()]);
      await all.api.switchTo("b", emptyOf(all));
      await settle(40);
      expect(all.source.getState()).toEqual({ notes: [] });
      expect(all.api.hasHydrated()).toBe(true);
      expect(old.api.hasHydrated()).toBe(false);
      expect(old.api.getSaveStatus()).toBe("failed");
      expect(await old.api.flush()).toBe(false);
      expect(old.errors.join()).toContain("same part of the store");
      all.type("by b");
      await all.api.flush();
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(saved("b")).toEqual({ notes: ["by b"] });
      old.api.destroy();
      all.api.destroy();
      memory.clear();
    }
  });

  it("does nothing after `destroy`, and stops when that comes in between", async () => {
    const all = await open();
    all.type("by a");
    const late = all.api.switchTo("b", emptyOf(all));
    all.api.destroy();
    // The store wasn't emptied, and whoever goes on has to know that.
    expect(late).rejects.toThrow("`destroy`");
    expect(all.api.switchTo("c", emptyOf(all))).rejects.toThrow("`destroy`");
    await settle();
    expect(all.source.getState()).toEqual({ notes: ["by a"] });
    expect(all.api.getOptions().name).toBe("a");
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("ends when the state is there, also when another load takes over", async () => {
    save("b", { notes: ["old b"] });
    const all = await open({ backend: createSlow().backend });
    await all.api.flush();
    let isFirst = true;
    all.api.onHydrate(() => {
      if (isFirst) queueMicrotask(() => void all.api.rehydrate());
      isFirst = false;
    });
    await all.api.switchTo("b", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["old b"] });
    expect(all.api.hasHydrated()).toBe(true);
  });

  it("goes where a listener or `reset` goes on to", async () => {
    save("c", { notes: ["old c"] });
    for (const from of ["status", "reset", "state"]) {
      memory.removeItem("a");
      const all = await open({ throttleMs: 1000 });
      all.type("by a");
      let isArmed = true;
      const goOn = () => {
        if (!isArmed) return;
        isArmed = false;
        void all.api.switchTo("c", emptyOf(all));
      };
      if (from === "status") all.api.onSaveStatus(goOn);
      if (from === "state") all.source.subscribe(goOn);
      await all.api.switchTo("b", () => {
        if (from === "reset") goOn();
        emptyOf(all)();
      });
      expect(all.source.getState()).toEqual({ notes: ["old c"] });
      expect(all.api.getOptions().name).toBe("c");
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(saved("b")).toBeUndefined();
      all.api.destroy();
    }
  });

  it("stops when a listener destroys the store on the way", async () => {
    save("b", { notes: ["old b"] });
    for (const listen of ["state", "status"]) {
      memory.removeItem("a");
      const all = await open({ throttleMs: 1000 });
      all.type("by a");
      if (listen === "state") all.source.subscribe(() => all.api.destroy());
      else all.api.onSaveStatus(() => all.api.destroy());
      const switched = all.api.switchTo("b", emptyOf(all));
      if (listen === "state") await switched;
      else expect(switched).rejects.toThrow("`destroy`");
      await settle(20);
      expect(all.source.getState().notes).not.toContain("old b");
      expect(saved("a")).toEqual({ notes: ["by a"] });
      expect(saved("b")).toEqual({ notes: ["old b"] });
    }
  });

  it("stops when a listener of the last save destroys the store", async () => {
    const source = createMockSource<Notes>({ notes: [] });
    const all = await open({
      onError: () => all.api.destroy(),
      backend: full((name) => name === "a"),
      source: {
        ...source,
        subscribe: (listener) =>
          source.subscribe(() => queueMicrotask(listener)),
      },
    });
    await settle();
    all.type("by a");
    expect(all.api.switchTo("b", emptyOf(all))).rejects.toThrow("`destroy`");
    await settle();
    expect(source.state).toEqual({ notes: ["by a"] });
    expect(all.api.getOptions().name).toBe("a");
  });

  it("rejects only where somebody waits, when a listener has switched too", async () => {
    // An unhandled rejection would fail this test.
    const all = await open({ throttleMs: 1000 });
    all.type("by a");
    let inner: Promise<void> | undefined;
    all.api.onSaveStatus(() => {
      inner ??= all.api.switchTo("c", emptyOf(all));
      inner.catch(() => {});
    });
    const outer = all.api.switchTo("b", emptyOf(all));
    all.api.destroy();
    expect(outer).rejects.toThrow("`destroy`");
    await settle();
    expect(inner).toBeDefined();
  });

  it("doesn’t start a stopped tab again, but shows what it can read", async () => {
    let outdated = 0;
    save("b", { notes: ["old b"] });
    const all = await open({ onOutdated: () => outdated++ });
    all.type("by a");
    save("a", { pages: 1 }, 2, 2);
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "a" }));
    await all.api.switchTo("b", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["old b"] });
    all.type("too old");
    expect(saved("a")).toEqual({ pages: 1 } as never);
    expect(saved("b")).toEqual({ notes: ["old b"] });
    expect(all.api.getSaveStatus()).toBe("failed");
    expect(outdated).toBe(1);
  });

  it("loads anew under the same name", async () => {
    const all = await open({
      backend: slowReads(1, 10),
      partialize: ({ notes }) => ({ notes }),
    });
    await all.api.flush();
    all.source.setState((state) => ({ ...state, secret: "of a" }));
    all.type("by a");
    await all.api.switchTo("a", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["by a"] });
  });

  it("runs `migrate` and `maxAge` for the new name only", async () => {
    save("b", { old: ["by b"] }, 0, Date.now());
    save("c", { notes: ["too old"] }, 1, 1);
    const all = await open({
      maxAge: 60_000,
      migrate: (state) => ({ notes: (state as { old: string[] }).old }),
    });
    all.type("by a");
    await all.api.switchTo("b", emptyOf(all));
    expect(saved("b")).toEqual({ notes: ["by b"] });
    await all.api.switchTo("c", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: [] });
    expect(memory.getItem("c")).toBeNull();
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("replaces nothing when the new entry can’t be read", async () => {
    const thrown = full(() => false);
    const source = createMockSource<Notes>({ notes: [] });
    save("b", { notes: ["old b"] });
    const all = await open({
      backend: {
        ...thrown,
        getItem(name) {
          if (name === "b") throw new Error("broken");
          return memory.getItem(name);
        },
      },
      // The change by `reset` is told only when the load has failed already.
      source: {
        ...source,
        subscribe: (listener) =>
          source.subscribe(() => queueMicrotask(listener)),
      },
    });
    all.type("by a");
    await all.api.switchTo("b", emptyOf(all));
    await settle();
    expect(all.errors).toEqual(["b hydrate: broken"]);
    expect(source.state).toEqual({ notes: [] });
    expect(saved("b")).toEqual({ notes: ["old b"] });
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });
});

describe("`switchTo` after a clear", () => {
  const openLater = () => {
    const source = createMockSource<Notes>({ notes: [] });
    return {
      ...source,
      subscribe: (listener: () => void) =>
        source.subscribe(() => queueMicrotask(listener)),
    };
  };

  it("saves what was typed when the clear was over long ago", async () => {
    for (const source of [
      createMockSource<Notes>({ notes: [] }),
      openLater(),
    ]) {
      const registry = createPersistRegistry();
      const all = await open({ registry, source });
      all.type("cleared");
      await settle();
      await registry.clearAll();
      await settle();
      source.setState(() => ({ notes: ["new"] }));
      await all.api.switchTo("b", emptyOf(all));
      expect(saved("a")).toEqual({ notes: ["new"] });
      memory.clear();
    }
  });

  it("saves a change right after `clearStorage`, but none from before", async () => {
    for (const isChanged of [false, true]) {
      const all = await open({ source: openLater() });
      all.type("before");
      void all.api.clearStorage();
      if (isChanged) all.source.setState(() => ({ notes: ["after"] }));
      await all.api.switchTo("b", emptyOf(all));
      await settle();
      expect(saved("a")).toEqual(isChanged ? { notes: ["after"] } : undefined);
      memory.clear();
    }
  });

  it("clears the entry of the last user, also in `reset` and after it has failed", async () => {
    for (const [isFailing, isAll] of [[false], [true], [true, true]]) {
      const registry = createPersistRegistry();
      save("a", { notes: ["by a"] });
      save("b", { notes: ["by b"] });
      const all = await open({ registry });
      await all.api
        .switchTo("b", () => {
          if (!isFailing) void all.api.clearStorage();
          else throw new Error("no way");
          emptyOf(all)();
        })
        .catch(() => {});
      if (isAll) await registry.clearAll();
      else if (isFailing) await all.api.clearStorage();
      expect(memory.getItem("a")).toBeNull();
      expect(saved("b")).toEqual({ notes: ["by b"] });
      memory.clear();
    }
  });

  it("saves nothing of a store that only follows the `reset` of another one", async () => {
    const one = await open();
    const two = await open({ name: "two" });
    one.type("by a");
    two.type("by a");
    one.source.subscribe(() =>
      two.source.setState((all) => ({ ...all, theme: "of one" })),
    );
    void two.api.clearStorage();
    await one.api.switchTo("b", emptyOf(one));
    await two.api.switchTo("two b", emptyOf(two));
    await settle();
    expect(memory.getItem("two")).toBeNull();
  });

  it("keeps a change after `clearStorage` that is found at the end of a load", async () => {
    const all = await open({ source: openLater() });
    const stop = all.api.onHydrate(() => {
      stop();
      void all.api.clearStorage();
      // Told only after the load, as the storage answers at once.
      queueMicrotask(() =>
        all.source.setState((state) => ({ ...state, theme: "after" })),
      );
    });
    const loaded = all.api.rehydrate();
    void loaded;
    for (let i = 0; i < 8 && !saved("a"); i++) await Promise.resolve();
    await all.api.switchTo("b", emptyOf(all));
    await settle();
    expect(saved("a")?.theme).toBe("after");
  });

  it("saves nothing of a store that only follows the load of another one", async () => {
    save("b", { notes: [], theme: "of b" });
    const one = await open();
    const two = await open({ name: "two" });
    two.type("by a");
    one.source.subscribe(() =>
      two.source.setState((all) => ({
        ...all,
        theme: one.source.getState().theme,
      })),
    );
    void two.api.clearStorage();
    one.api.setOptions({ name: "b" });
    await one.api.rehydrate();
    expect(two.source.getState().theme).toBe("of b");
    await two.api.switchTo("two b", emptyOf(two));
    await settle();
    expect(memory.getItem("two")).toBeNull();
  });

  it("leaves a name alone that only came after the clear", async () => {
    save("b", { notes: ["by b"] });
    for (const isLoaded of [false, true]) {
      const registry = createPersistRegistry();
      const all = await open({ registry });
      all.type("by a");
      const cleared = registry.clearAll();
      all.api.setOptions({ name: "b" });
      const loaded = all.api.rehydrate();
      if (isLoaded) await loaded;
      await all.api.switchTo("c", emptyOf(all));
      await cleared;
      await settle();
      expect(memory.getItem("a")).toBeNull();
      expect(saved("b")).toEqual({ notes: ["by b"] });
      all.api.destroy();
    }
  });

  it("finds the untold change of a name, also after a told one under another", async () => {
    const all = await open({
      backend: slowReads(5),
      skipHydration: true,
      source: openLater(),
    });
    void all.api.rehydrate();
    all.type("early, for a");
    await Promise.resolve();
    all.api.setOptions({ name: "b" });
    void all.api.rehydrate();
    all.source.setState(() => ({ notes: ["by b"] }));
    await all.api.switchTo("c", emptyOf(all));
    await settle(20);
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  it("knows a name only once, also when it is cleared in the `reset` back to it", async () => {
    const all = await open({ backend: slowReads(5, 20) });
    await all.api.flush();
    all.type("cleared");
    await all.api.flush();
    await all.api
      .switchTo("b", () => {
        throw new Error("no way");
      })
      .catch(() => {});
    const back = () => {
      void all.api.clearStorage();
      emptyOf(all)();
    };
    void all.api.switchTo("a", back);
    await settle(1);
    all.type("early");
    void all.api.switchTo("c", emptyOf(all));
    await settle(1);
    await all.api.switchTo("a", emptyOf(all));
    expect(all.source.getState()).toEqual({ notes: ["early"] });
    await settle(50);
    expect(saved("a")).toEqual({ notes: ["early"] });
  });

  it("keeps a change after `clearStorage` when a listener switches again meanwhile", async () => {
    const all = await open({
      source: openLater(),
      backend: slowReads(1, 5),
    });
    await all.api.flush();
    void all.api.clearStorage();
    all.source.setState(() => ({ notes: ["after"] }));
    const stop = all.api.onSaveStatus((status) => {
      if (status !== "saving") return;
      stop();
      void all.api.switchTo("c", emptyOf(all));
    });
    await all.api.switchTo("b", emptyOf(all));
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["after"] });
  });

  it("saves nothing when a listener switches in the middle of a load", async () => {
    save("b", { notes: ["by b"] });
    const raw = memory.getItem("b");
    const all = await open();
    const stop = all.source.subscribe(() => {
      if (!all.source.getState().notes.includes("by b")) return;
      stop.unsubscribe();
      void all.api.switchTo("c", emptyOf(all));
    });
    await all.api.switchTo("b", emptyOf(all));
    await settle();
    expect(all.api.getOptions().name).toBe("c");
    expect(memory.getItem("b")).toBe(raw);
  });
});

describe("a `reset` that goes wrong", () => {
  it("throws: nothing is loaded or saved until a later switch succeeds", async () => {
    save("b", { notes: ["old b"] });
    const all = await open({ crossTab: true });
    const { api, errors, source, type } = all;
    type("by a");
    const heard: boolean[] = [];
    api.onHydrate(() => heard.push(api.hasHydrated()));
    const failed = api.switchTo("b", () => {
      throw new Error("no way");
    });
    expect(failed).rejects.toThrow("no way");
    await failed.catch(() => {});
    expect(errors).toEqual(["b hydrate: no way"]);
    expect(api.hasHydrated()).toBe(false);
    expect(api.getSaveStatus()).toBe("failed");
    expect(await api.flush()).toBe(false);
    // `useHydrated` listens to this.
    expect(heard).toEqual([false]);

    type("by b, in the state of a");
    await api.rehydrate();
    page.dispatchEvent(
      Object.assign(new Event("storage"), { key: "b", newValue: "x" }),
    );
    api.setOptions({ name: "c" });
    await api.rehydrate();
    type("more");
    await settle();
    expect(api.hasHydrated()).toBe(false);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toEqual({ notes: ["old b"] });
    expect(saved("c")).toBeUndefined();

    await api.switchTo("b", emptyOf(all));
    expect(source.getState()).toEqual({ notes: ["old b"] });
    expect(api.getSaveStatus()).toBe("saved");
    type("by b");
    expect(saved("b")).toEqual({ notes: ["old b", "by b"] });
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("returns a promise: that is refused, as there would be a gap", async () => {
    const all = await open();
    all.type("by a");
    const reset = async () => {
      await settle(1);
      throw new Error("later");
    };
    expect(
      // @ts-expect-error `reset` must not return a promise.
      all.api.switchTo("b", reset),
    ).rejects.toThrow("returned a promise");
    await settle();
    expect(all.api.hasHydrated()).toBe(false);
    expect(saved("b")).toBeUndefined();
  });

  it("is missing: that is a type error, and nothing is mixed up", async () => {
    const all = await open();
    all.type("by a");
    expect(
      // @ts-expect-error Persist can't know the empty state.
      all.api.switchTo("b"),
    ).rejects.toThrow();
    await settle();
    all.type("in the state of a");
    expect(saved("b")).toBeUndefined();
  });

  it("may return anything else", async () => {
    const all = await open();
    const { api } = all;
    await api.switchTo("b", () => ({ type: "reset" }));
    await api.switchTo("c", () => 1);
    await api.switchTo("d", () => null);
    await api.switchTo("e", () => api);
    expect(api.getOptions().name).toBe("e");
  });

  it("isn’t in the way of a newer call", async () => {
    save("c", { notes: ["old c"] });
    const all = await open();
    await all.api.switchTo("b", () => {
      void all.api.switchTo("c", emptyOf(all));
      throw new Error("too late");
    });
    expect(all.source.getState()).toEqual({ notes: ["old c"] });
    expect(all.errors).toEqual(["b hydrate: too late"]);
  });
});

describe("`switchTo` without a storage", () => {
  it("empties the store all the same", async () => {
    const source = createMockSource<Notes>({ notes: ["by a"] });
    const errors: string[] = [];
    const api = persistSource(source, {
      name: "a",
      storage: createStorage<Notes>(() => {
        throw new Error("blocked");
      }, jsonCodec()),
      onError: (error, { name }) =>
        errors.push(`${name}: ${(error as Error).message}`),
    });
    errors.length = 0;
    const heard: string[] = [];
    let isLost = true;
    const first = api.switchTo("b", () => (isLost = false));
    await Promise.all([first, api.switchTo("c", emptyOf({ source }))]);
    expect(isLost).toBe(true);
    expect(source.state).toEqual({ notes: [] });
    expect(api.getOptions().name).toBe("c");
    api.onHydrate(() => heard.push(`start ${api.hasHydrated()}`));
    api.onFinishHydration(() => heard.push(`end ${api.hasHydrated()}`));
    const failed = api.switchTo("d", () => {
      throw new Error("no way");
    });
    expect(failed).rejects.toThrow("no way");
    await failed.catch(() => {});
    expect(errors).toEqual(["d: no way"]);
    // As with a storage: the state is still the one of the last user.
    expect(api.hasHydrated()).toBe(false);
    await api.switchTo("d", emptyOf({ source }));
    expect(heard).toEqual(["start false", "start false", "end true"]);
    source.setState(() => ({ notes: ["by d"] }));
    api.destroy();
    expect(api.switchTo("e", emptyOf({ source }))).rejects.toThrow("`destroy`");
    await settle();
    expect(source.state).toEqual({ notes: ["by d"] });
  });
});
