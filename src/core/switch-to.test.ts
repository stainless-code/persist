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

describe("switchTo", () => {
  it("shows the next user, and nothing of the last one", async () => {
    save("b", { theme: "dark" });
    const { api, source, type } = await open();
    source.setState((all) => ({ ...all, theme: "blue", secret: "of a" }));
    type("by a");
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: [], theme: "dark" });
    expect(api.getOptions().name).toBe("b");
    expect(api.hasHydrated()).toBe(true);
    await api.switchTo("a");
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
      const { api, type } = await open(options);
      type("by a");
      save("c", { theme: "dark" });
      const raw = memory.getItem("c");
      await api.switchTo("b");
      await settle();
      expect(memory.getItem("b")).toBeNull();
      expect(api.getSaveStatus()).toBe("saved");
      await api.switchTo("c");
      await settle();
      expect(memory.getItem("c")).toBe(raw);
      type("by c");
      await settle();
      expect(saved("c")).toEqual({ theme: "dark", notes: ["by c"] });
      api.destroy();
      memory.clear();
    }
  });

  it("saves what still waits first, and waits for a slow storage", async () => {
    const { asked, backend } = createSlow();
    const { api, source, type } = await open({ backend, throttleMs: 1000 });
    await api.flush();
    type("by a");
    const switched = api.switchTo("b");
    expect(source.getState().notes).toEqual(["by a"]);
    await switched;
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(asked.slice(-3)).toEqual(["set a", "get b", "get b"]);
    expect(saved("b")).toBeUndefined();
  });

  it("goes on when that fails, and `onError` hears of the right name", async () => {
    const { api, errors, source, type } = await open({
      backend: full((name) => name === "a"),
      throttleMs: 5,
    });
    type("by a");
    await api.switchTo("b");
    expect(errors).toEqual(["a write: full"]);
    expect(source.getState()).toEqual({ notes: [] });
    expect(api.getSaveStatus()).toBe("saved");
    type("by b");
    expect(await api.flush()).toBe(true);
    expect(saved("b")).toEqual({ notes: ["by b"] });
  });

  it("waits for a `retryWrite` of the last user", async () => {
    let tries = 0;
    const { api, type } = await open({
      backend: full((name) => name === "a" && ++tries < 3),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    await api.switchTo("b");
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toBeUndefined();
  });

  it("is loading from the first moment on, and tells it like `rehydrate`", async () => {
    save("b", { notes: ["old b"] });
    const { backend } = createSlow();
    const { api, source, type } = await open({ backend });
    await api.flush();
    type("by a");
    await api.flush();
    const heard: string[] = [];
    const say = (what: string) => (state: Notes) =>
      heard.push(`${what} ${api.hasHydrated()} ${state.notes.join()}`);
    api.onHydrate(say("start"));
    api.onFinishHydration(say("end"));
    source.subscribe(() => say("state")(source.getState()));
    await api.switchTo("b");
    expect(heard).toEqual([
      "state false ",
      "start false ",
      "state false old b",
      "end true old b",
    ]);
  });

  it("treats a change while it loads as at a normal start", async () => {
    save("b", { theme: "dark" });
    const { backend } = createSlow();
    const { api, source, type } = await open({ backend });
    await api.flush();
    api.onHydrate(() => queueMicrotask(() => type("by b")));
    await api.switchTo("b");
    expect(await api.flush()).toBe(true);
    expect(source.getState()).toEqual({ notes: ["by b"], theme: "dark" });
    expect(saved("b")).toEqual({ notes: ["by b"], theme: "dark" });
    expect(saved("a")).toBeUndefined();
  });

  it("goes to the last one when two overlap, and writes nothing of the other", async () => {
    save("b", { notes: ["old b"] });
    save("c", { notes: ["old c"] });
    const untouched = memory.getItem("b");
    const { asked, backend } = createSlow();
    const { api, source, type } = await open({ backend, throttleMs: 5 });
    await api.flush();
    type("by a");
    const first = api.switchTo("b");
    const second = api.switchTo("c");
    await Promise.all([first, second]);
    expect(source.getState()).toEqual({ notes: ["old c"] });
    expect(asked).not.toContain("get b");

    // Now the first one is loading already, and somebody types.
    const third = api.switchTo("b");
    while (api.hasHydrated()) await Promise.resolve();
    type("lost");
    const fourth = api.switchTo("a");
    await Promise.all([third, fourth]);
    await settle(20);
    expect(source.getState()).toEqual({ notes: ["by a"] });
    expect(memory.getItem("b")).toBe(untouched);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("c")).toEqual({ notes: ["old c"] });
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("lets a first load end, so that nothing typed meanwhile is lost", async () => {
    save("a", { theme: "dark" });
    const { backend } = createSlow();
    const { api, source, type } = await open({ backend });
    type("by a");
    await api.switchTo("b");
    expect(saved("a")).toEqual({ theme: "dark", notes: ["by a"] });
    expect(source.getState()).toEqual({ notes: [] });
    expect(saved("b")).toBeUndefined();
  });

  it("can be the first load", async () => {
    save("b", { theme: "dark" });
    const { api, source, type } = await open({ skipHydration: true });
    type("of nobody");
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: [], theme: "dark" });
    type("by b");
    expect(saved("b")).toEqual({ theme: "dark", notes: ["by b"] });
    expect(saved("a")).toBeUndefined();
  });

  it("doesn’t bring back what `clearStorage` removed", async () => {
    const { api, source, type } = await open();
    type("by a");
    await api.clearStorage();
    await api.switchTo("b");
    await settle();
    expect(saved("a")).toBeUndefined();
    expect(source.getState()).toEqual({ notes: [] });
  });

  it("does nothing after `destroy`, and stops when that comes in between", async () => {
    const { api, source, type } = await open();
    type("by a");
    const late = api.switchTo("b");
    api.destroy();
    await late;
    await api.switchTo("c");
    expect(source.getState()).toEqual({ notes: ["by a"] });
    expect(api.getOptions().name).toBe("a");
  });

  it("follows other tabs under the new name", async () => {
    const { api, source } = await open({ crossTab: true });
    const tell = (name: string) =>
      page.dispatchEvent(
        Object.assign(new Event("storage"), {
          key: name,
          newValue: memory.getItem(name),
          storageArea: memory,
        }),
      );
    await api.switchTo("b");
    save("a", { notes: ["a, in another tab"] });
    tell("a");
    await settle();
    expect(source.getState()).toEqual({ notes: [] });
    save("b", { notes: ["b, in another tab"] });
    tell("b");
    await settle();
    expect(source.getState()).toEqual({ notes: ["b, in another tab"] });
  });

  it("ends when the state is there, also when another load takes over", async () => {
    save("b", { notes: ["old b"] });
    const { backend } = createSlow();
    const { api, source } = await open({ backend });
    await api.flush();
    api.onHydrate(() => {
      if (once) return;
      once = true;
      queueMicrotask(() => void api.rehydrate());
    });
    let once = false;
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: ["old b"] });
    expect(api.hasHydrated()).toBe(true);
  });

  it("ends every overlapping call when the last one is there", async () => {
    save("c", { notes: ["old c"] });
    const { backend } = createSlow();
    const { api, source, type } = await open({ backend, throttleMs: 50 });
    await api.flush();
    type("by a");
    const seen: string[] = [];
    const look = () =>
      seen.push(
        `${api.getOptions().name} ${api.hasHydrated()} ${source.getState().notes.join()}`,
      );
    await Promise.all([
      api.switchTo("b").then(look),
      api.switchTo("c").then(look),
    ]);
    // And while the first one is loading already.
    const first = api.switchTo("b").then(look);
    while (api.hasHydrated()) await Promise.resolve();
    await Promise.all([first, api.switchTo("c").then(look)]);
    expect(seen).toEqual(Array(4).fill("c true old c"));
  });

  it("ends every call when a listener goes on to yet another name", async () => {
    save("c", { notes: ["old c"] });
    const { backend } = createSlow();
    const { api, source } = await open({ backend });
    await api.flush();
    let isArmed = true;
    source.subscribe(() => {
      if (!isArmed) return;
      isArmed = false;
      void api.switchTo("c");
    });
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: ["old c"] });
    expect(api.hasHydrated()).toBe(true);
  });

  it("stops when a listener destroys the store on the way", async () => {
    save("b", { notes: ["old b"] });
    for (const listen of ["state", "status"]) {
      const { asked, backend } = createSlow();
      const { api, source, type } = await open({
        backend: listen === "status" ? full(() => true) : backend,
      });
      await api.flush();
      type("by a");
      await api.flush();
      const heard: string[] = [];
      api.onHydrate(() => heard.push("start"));
      api.onFinishHydration(() => heard.push("end"));
      if (listen === "state") source.subscribe(() => api.destroy());
      else api.onSaveStatus(() => api.destroy());
      await api.switchTo("b");
      await settle(20);
      expect(heard).toEqual([]);
      expect(source.getState()).toEqual({ notes: [] });
      expect(asked).not.toContain("get b");
    }
  });

  it("waits for what is still unsaved under the name it goes back to", async () => {
    let isFull = true;
    const { api, source, type } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    api.setOptions({ name: "b" });
    type("by b");
    await api.switchTo("c");
    type("by c");
    setTimeout(() => (isFull = false), 10);
    await api.switchTo("a");
    expect(source.getState()).toEqual({ notes: ["by a"] });
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("c")).toEqual({ notes: ["by c"] });
  });

  it("starts anew on a store that stopped as an old tab, but only with another name", async () => {
    let outdated = 0;
    const { api, source, type } = await open({ onOutdated: () => outdated++ });
    type("by a");
    save("a", { pages: 1 }, 2, 2);
    page.dispatchEvent(Object.assign(new Event("storage"), { key: "a" }));
    expect(api.getSaveStatus()).toBe("failed");
    await api.switchTo("a");
    type("too old");
    expect(saved("a")).toEqual({ pages: 1 } as never);
    expect(api.getSaveStatus()).toBe("failed");
    expect(outdated).toBe(1);

    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: [] });
    expect(api.getSaveStatus()).toBe("saved");
    type("by b");
    expect(saved("b")).toEqual({ notes: ["by b"] });
    expect(saved("a")).toEqual({ pages: 1 } as never);
  });

  it("loads anew under the same name", async () => {
    const { api, source, type } = await open({
      partialize: ({ notes }) => ({ notes }),
    });
    source.setState((all) => ({ ...all, secret: "of a" }));
    type("by a");
    await api.switchTo("a");
    expect(source.getState()).toEqual({ notes: ["by a"] });
  });

  it("runs `migrate` and `maxAge` for the new name only", async () => {
    save("b", { old: ["by b"] }, 0, Date.now());
    save("c", { notes: ["too old"] }, 1, 1);
    const { api, source, type } = await open({
      maxAge: 60_000,
      migrate: (state) => ({ notes: (state as { old: string[] }).old }),
    });
    type("by a");
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: ["by b"] });
    expect(saved("b")).toEqual({ notes: ["by b"] });
    await api.switchTo("c");
    expect(source.getState()).toEqual({ notes: [] });
    expect(memory.getItem("c")).toBeNull();
    expect(saved("a")).toEqual({ notes: ["by a"] });
  });

  it("goes back to the start when the new entry can’t be read", async () => {
    const { api, errors, source, type } = await open({
      backend: {
        getItem(name) {
          if (name === "b") throw new Error("broken");
          return memory.getItem(name);
        },
        setItem: (name, raw) => memory.setItem(name, raw),
        removeItem: (name) => memory.removeItem(name),
      },
    });
    type("by a");
    await api.switchTo("b");
    expect(errors).toEqual(["b hydrate: broken"]);
    expect(source.getState()).toEqual({ notes: [] });
    expect(api.hasHydrated()).toBe(true);
  });

  it("goes back to the start without a storage, too", async () => {
    const source = createMockSource<Notes>({ notes: [] });
    const api = persistSource(source, {
      name: "a",
      storage: undefined,
      onError() {},
    });
    source.setState(() => ({ notes: ["by a"], secret: "of a" }));
    await api.switchTo("b");
    expect(source.getState()).toEqual({ notes: [] });
    expect(api.getOptions().name).toBe("b");
    expect(api.hasHydrated()).toBe(true);
    api.destroy();
    source.setState(() => ({ notes: ["by b"] }));
    await api.switchTo("c");
    expect(source.getState()).toEqual({ notes: ["by b"] });
  });

  it("hears of a store that can’t go back, also without a storage", async () => {
    for (const storage of [
      undefined,
      createStorage(() => memory, jsonCodec()),
    ]) {
      const errors: string[] = [];
      const api = persistSource<Notes>(
        {
          getState: () => ({ notes: [] }),
          setState() {},
          subscribe: () => ({ unsubscribe() {} }),
          replaceState() {
            throw new Error("no way back");
          },
        },
        {
          name: "a",
          storage: storage as never,
          onError: (error, { name, phase }) =>
            errors.push(`${name} ${phase}: ${(error as Error).message}`),
        },
      );
      errors.length = 0;
      await api.switchTo("b");
      expect(errors).toEqual(["b hydrate: no way back"]);
      expect(api.hasHydrated()).toBe(true);
      api.destroy();
    }
  });

  it("knows the start when a source changes its state in place", async () => {
    const day = new Date(5);
    const make = () => ({
      list: [{ n: 1 }],
      byId: new Map([["x", { n: 1 }]]),
      tags: new Set(["x"]),
      day: new Date(5),
      act: () => "acts",
    });
    const state = make();
    const listeners = new Set<() => void>();
    const source: PersistableSource<typeof state> = {
      getState: () => state,
      setState(updater) {
        Object.assign(state, updater(state));
        for (const listener of listeners) listener();
      },
      subscribe(listener) {
        listeners.add(listener);
        return { unsubscribe: () => listeners.delete(listener) };
      },
    };
    const api = persistSource(source, {
      name: "a",
      storage: createStorage<typeof state>(() => memory, jsonCodec()),
      partialize: () => ({}) as never,
    });
    await settle();
    const { act } = state;
    for (const next of ["b", "c"]) {
      state.list[0]!.n = 2;
      state.list.push({ n: 3 });
      state.byId.get("x")!.n = 2;
      state.tags.add("y");
      state.day.setTime(9);
      await api.switchTo(next);
      expect(state.list).toEqual([{ n: 1 }]);
      expect(state.byId).toEqual(new Map([["x", { n: 1 }]]));
      expect(state.tags).toEqual(new Set(["x"]));
      expect(state.day).toEqual(day);
      expect(state.act).toBe(act);
    }
  });

  it("copies a `Map` and a `Set` that contain themselves, and a field with a symbol", async () => {
    const mark = Symbol("mark");
    const map = new Map<string, unknown>([["k", "start"]]);
    map.set("self", map);
    const set = new Set<unknown>(["start"]);
    set.add(set);
    const { api, source } = await open({
      source: createMockSource({ map, set, [mark]: "start" }) as never,
      partialize: () => ({}) as never,
    });
    map.set("secret", "of a");
    set.add("of a");
    await api.switchTo("b");
    const now = source.getState() as unknown as {
      map: typeof map;
      set: typeof set;
      [mark]: string;
    };
    expect(now.map.get("self")).toBe(now.map);
    expect([...now.map.keys()]).toEqual(["k", "self"]);
    expect(now.set.has(now.set)).toBe(true);
    expect(now.set.size).toBe(2);
    expect(now[mark]).toBe("start");
  });

  it("asks a source with `replaceState` to remove what was added", async () => {
    const state: Notes = { notes: [] };
    const listeners = new Set<() => void>();
    const tell = () => {
      for (const listener of listeners) listener();
    };
    const merging: PersistableSource<Notes> = {
      getState: () => ({ ...state }),
      setState(updater) {
        Object.assign(state, updater(state));
        tell();
      },
      subscribe(listener) {
        listeners.add(listener);
        return { unsubscribe: () => listeners.delete(listener) };
      },
    };
    const first = await open({ source: merging });
    first.source.setState((all) => ({ ...all, secret: "of a" }));
    await first.api.switchTo("b");
    // Without it, a source gets back the start, over what is there.
    expect(state).toEqual({ notes: [], secret: "of a" });
    first.api.destroy();
    delete state.secret;

    const second = await open({
      source: {
        ...merging,
        replaceState(next) {
          for (const key of Object.keys(state)) delete state[key as "theme"];
          Object.assign(state, next);
          tell();
        },
      } as PersistableSource<Notes>,
    });
    second.source.setState((all) => ({ ...all, secret: "of a" }));
    await second.api.switchTo("b");
    expect(state).toEqual({ notes: [] });
    await settle();
    expect(saved("b")).toBeUndefined();
  });
});

describe("another name with `setOptions`", () => {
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

  it("saves for the old name only what was there, when lists change in place", async () => {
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

  it("can be followed by a switch while the old name is still tried", async () => {
    let isFull = true;
    const { api, source, type } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    void api.rehydrate();
    type("early");
    api.setOptions({ name: "b" });
    setTimeout(() => (isFull = false), 10);
    await api.switchTo("c");
    await settle(20);
    expect(source.getState()).toEqual({ notes: [] });
    expect(saved("a")).toEqual({ notes: ["by a", "early"] });
    expect(saved("b")).toBeUndefined();
    expect(saved("c")).toBeUndefined();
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

  it("saves for the old name when a listener of the status sets another one", async () => {
    const { api, type } = await open({ throttleMs: 5 });
    api.onSaveStatus((status) => {
      if (status === "saving") api.setOptions({ name: "b" });
    });
    type("by a");
    await settle(20);
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toBeUndefined();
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

  it("puts nothing into the next user’s state when `merge` goes on to them", async () => {
    save("a", { notes: ["old a"] });
    save("b", { theme: "of b" });
    let isArmed = false;
    const { backend } = createSlow();
    const { api, source } = await open({
      backend,
      merge: (saved, current) => {
        if (isArmed && (saved as Notes).notes) void api.switchTo("b");
        return { ...current, ...(saved as Notes) };
      },
    });
    await api.flush();
    await api.switchTo("c");
    isArmed = true;
    await api.switchTo("a");
    expect(source.getState()).toEqual({ notes: [], theme: "of b" });
    expect(saved("b")).toEqual({ theme: "of b" } as never);
  });

  it("waits for an unfinished save when the name comes back", async () => {
    let isFull = true;
    const { api, source, type } = await open({
      backend: full((name) => name === "a" && isFull),
      retryWrite: async ({ state }) => {
        await settle();
        return state;
      },
    });
    type("by a");
    api.setOptions({ name: "b" });
    source.setState(() => ({ notes: ["by b"] }));
    api.setOptions({ name: "a" });
    setTimeout(() => (isFull = false), 10);
    await api.rehydrate();
    expect(saved("a")).toEqual({ notes: ["by a"] });
    expect(saved("b")).toEqual({ notes: ["by b"] });
    expect(source.getState()).toEqual({ notes: ["by a"] });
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
});
