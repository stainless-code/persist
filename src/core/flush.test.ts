import { describe, expect, it } from "bun:test";

import { createPinia, defineStore } from "pinia";
import { proxy } from "valtio/vanilla";

import { persistStore } from "../adapters/sources/pinia";
import { persistProxy } from "../adapters/sources/valtio";
import { createMockSource } from "../testing/mock-source";
import { createJSONStorage, persistSource } from "./persist-core";
import type { PersistOptions, StateStorage } from "./persist-core";

interface State {
  n: number;
}
type Item = string | null;

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

/** Each write waits until the test ends it. */
function createSlowStorage() {
  const items = new Map<string, string>();
  const writes: { finish: () => void; fail: (error: Error) => void }[] = [];
  const storage: StateStorage = {
    getItem: async (name): Promise<Item> => items.get(name) ?? null,
    setItem: (name, value) =>
      new Promise<void>((resolve, reject) => {
        writes.push({
          finish: () => {
            items.set(name, value);
            resolve();
          },
          fail: reject,
        });
      }),
    removeItem: async (name) => void items.delete(name),
  };
  return { storage, items, writes };
}

const savedIn = (items: Map<string, string>): State | undefined => {
  const text = items.get("app");
  return text === undefined
    ? undefined
    : (JSON.parse(text) as { state: State }).state;
};

function setup(options: Partial<PersistOptions<State>> = {}) {
  const items = new Map<string, string>();
  const storage: StateStorage = {
    getItem: (name) => items.get(name) ?? null,
    setItem: (name, value) => void items.set(name, value),
    removeItem: (name) => void items.delete(name),
  };
  const source = createMockSource<State>({ n: 0 });
  const saved = persistSource(source, {
    name: "app",
    storage: createJSONStorage<State>(() => storage),
    onError: () => {},
    ...options,
  });
  const set = (n: number) => source.setState(() => ({ n }));
  return { items, source, saved, set };
}

describe("flush", () => {
  it("writes a waiting change before it returns, and the store goes on being saved", async () => {
    const { items, saved, set } = setup({ throttleMs: 60_000 });
    await settle();
    set(1);
    expect(savedIn(items)).toBeUndefined();

    const done = saved.flush();
    expect(savedIn(items)).toEqual({ n: 1 });
    expect(await done).toBe(true);

    set(2);
    expect(await saved.flush()).toBe(true);
    expect(savedIn(items)).toEqual({ n: 2 });
    saved.destroy();
  });

  it("doesn't write when nothing is waiting", async () => {
    let writes = 0;
    const { saved } = setup({
      storage: createJSONStorage<State>(() => ({
        getItem: () => null,
        setItem: () => void writes++,
        removeItem: () => {},
      })),
    });
    await settle();
    expect(await saved.flush()).toBe(true);
    expect(writes).toBe(0);
  });

  it("waits for a write that is on its way", async () => {
    const { storage, items, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    await settle();
    set(1);
    let result: boolean | undefined;
    void saved.flush().then((ok) => (result = ok));
    await settle();
    expect(result).toBeUndefined();
    writes[0]!.finish();
    await settle();
    expect(result).toBe(true);
    expect(savedIn(items)).toEqual({ n: 1 });
  });

  it("waits for changes that come in between", async () => {
    const { storage, items, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    await settle();
    set(1);
    let result: boolean | undefined;
    void saved.flush().then((ok) => (result = ok));
    set(2);
    writes[0]!.finish();
    await settle();
    expect(result).toBeUndefined();
    writes[1]!.finish();
    await settle();
    expect(result).toBe(true);
    expect(savedIn(items)).toEqual({ n: 2 });
  });

  it("says false when the write fails, and onError hears about it", async () => {
    const phases: string[] = [];
    const { saved, set } = setup({
      storage: createJSONStorage<State>(() => ({
        getItem: () => null,
        setItem: () => {
          throw new Error("full");
        },
        removeItem: () => {},
      })),
      onError: (_error, { phase }) => phases.push(phase),
    });
    await settle();
    set(1);
    expect(await saved.flush()).toBe(false);
    expect(phases).toEqual(["write"]);
  });

  it("says true when a smaller state fits", async () => {
    const { storage, items, writes } = createSlowStorage();
    const { saved, set } = setup({
      storage: createJSONStorage(() => storage),
      retryWrite: ({ errorCount }) =>
        errorCount === 1 ? { n: -1 } : undefined,
    });
    await settle();
    set(1);
    const done = saved.flush();
    writes[0]!.fail(new Error("full"));
    await settle();
    writes[1]!.finish();
    expect(await done).toBe(true);
    expect(savedIn(items)).toEqual({ n: -1 });
  });

  it("waits for loading, then saves the change that was made meanwhile", async () => {
    const { storage, items, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    set(7);
    const done = saved.flush();
    await settle();
    writes[0]!.finish();
    expect(await done).toBe(true);
    expect(savedIn(items)).toEqual({ n: 7 });
  });

  it("doesn't hang when loading hasn't been asked for", async () => {
    const { items, saved, set } = setup({ skipHydration: true });
    set(1);
    expect(await saved.flush()).toBe(false);
    expect(savedIn(items)).toBeUndefined();
  });

  it("keeps a waiting change when two reloads overlap", async () => {
    const { items, saved, set } = setup({ throttleMs: 60_000 });
    await settle();
    set(5);
    void saved.rehydrate();
    void saved.rehydrate();
    expect(await saved.flush()).toBe(true);
    expect(savedIn(items)).toEqual({ n: 5 });
    saved.destroy();
  });

  it("ends when the store is destroyed while it loads", async () => {
    const { storage } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    set(1);
    const done = saved.flush();
    saved.destroy();
    expect(await done).toBe(false);
  });

  it("says false without a storage", async () => {
    const { saved } = setup({
      storage: createJSONStorage<State>(() => {
        throw new Error("blocked");
      }),
    });
    expect(await saved.flush()).toBe(false);
    expect(saved.getSaveStatus()).toBe("failed");
  });

  it("ends when the store is destroyed meanwhile", async () => {
    const { storage, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    await settle();
    set(1);
    const done = saved.flush();
    saved.destroy();
    writes[0]!.finish();
    expect(await done).toBe(true);
  });
});

/** They tell a change only in a moment. An app waits for `flush` right after it. */
const LATE: Record<
  string,
  () => {
    add: () => void;
    attach: (options: PersistOptions<State>) => {
      flush: () => Promise<boolean>;
    };
  }
> = {
  Valtio: () => {
    const state = proxy({ n: 0 });
    return {
      add: () => void state.n++,
      attach: (options) => persistProxy(state, options),
    };
  },
  Pinia: () => {
    const useCount = defineStore("app", { state: () => ({ n: 0 }) });
    const store = useCount(createPinia());
    return {
      add: () => void store.n++,
      attach: (options) => persistStore(store, options),
    };
  },
};
describe.each(Object.entries(LATE))(
  "flush right after a change in %s",
  (_, make) => {
    it("ends when a slow storage has it", async () => {
      const { storage, items, writes } = createSlowStorage();
      const { add, attach } = make();
      const saved = attach({
        name: "app",
        storage: createJSONStorage(() => storage),
      });
      await settle();
      add();
      let isOver = false;
      const flushed = saved.flush().then((isSaved) => {
        isOver = true;
        return isSaved;
      });
      await settle();
      // The app would load the page anew now, or remove the entry of a guest.
      expect(isOver).toBe(false);
      writes[0]!.finish();
      expect(await flushed).toBe(true);
      expect(savedIn(items)).toEqual({ n: 1 });
    });

    it("says false when a storage is full", async () => {
      const { add, attach } = make();
      const saved = attach({
        name: "app",
        storage: createJSONStorage(() => ({
          getItem: () => null,
          setItem() {
            throw new Error("full");
          },
          removeItem() {},
        })),
        onError: () => {},
      });
      await settle();
      add();
      expect(await saved.flush()).toBe(false);
    });
  },
);

describe("save status", () => {
  it("goes from saved to saving and back, once each", async () => {
    const { saved, set } = setup({ throttleMs: 20 });
    await settle();
    const seen: string[] = [];
    const stop = saved.onSaveStatus((status) => seen.push(status));
    expect(saved.getSaveStatus()).toBe("saved");
    set(1);
    set(2);
    expect(saved.getSaveStatus()).toBe("saving");
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(seen).toEqual(["saving", "saved"]);
    stop();
    set(3);
    expect(seen).toHaveLength(2);
    saved.destroy();
  });

  it("says nothing for a write that is done at once", async () => {
    const { saved, set } = setup();
    await settle();
    const seen: string[] = [];
    saved.onSaveStatus((status) => seen.push(status));
    set(1);
    expect(seen).toEqual([]);
    expect(saved.getSaveStatus()).toBe("saved");
  });

  it("stays on the latest write when an older one ends or fails later", async () => {
    const { storage, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    await settle();
    set(1);
    set(2);
    writes[1]!.finish();
    await settle();
    expect(saved.getSaveStatus()).toBe("saved");
    writes[0]!.fail(new Error("late"));
    await settle();
    expect(saved.getSaveStatus()).toBe("saved");
  });

  it("recovers after a failure", async () => {
    let isFull = true;
    const { saved, set } = setup({
      storage: createJSONStorage<State>(() => ({
        getItem: () => null,
        setItem: () => {
          if (isFull) throw new Error("full");
        },
        removeItem: () => {},
      })),
    });
    await settle();
    set(1);
    expect(saved.getSaveStatus()).toBe("failed");
    isFull = false;
    set(2);
    expect(saved.getSaveStatus()).toBe("saved");
  });

  it("isn't stuck when a reload or a clear comes in between", async () => {
    const { storage, writes } = createSlowStorage();
    const { saved, set } = setup({ storage: createJSONStorage(() => storage) });
    await settle();
    set(1);
    const loaded = saved.rehydrate();
    writes[0]!.finish();
    await loaded;
    await settle();
    expect(saved.getSaveStatus()).toBe("saved");

    const other = setup({ throttleMs: 60_000 });
    await settle();
    other.set(1);
    void other.saved.clearStorage();
    expect(other.saved.getSaveStatus()).toBe("saved");
    expect(await other.saved.flush()).toBe(true);
    expect(savedIn(other.items)).toBeUndefined();
  });

  it("keeps going when a listener throws", async () => {
    const errors: unknown[] = [];
    const { items, saved, set } = setup({
      throttleMs: 1,
      onError: (error) => errors.push(error),
    });
    await settle();
    saved.onSaveStatus(() => {
      throw new Error("listener");
    });
    set(1);
    await settle();
    expect(savedIn(items)).toEqual({ n: 1 });
    expect(errors.length).toBeGreaterThan(0);
  });
});
