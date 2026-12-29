import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import {
  createStandardSchemaStorage,
  createStandardSchemaStorageAsync,
  standardSchemaCodec,
  withStandardSchema,
  withStandardSchemaAsync,
} from "../adapters/codecs/standard-schema";
import type { StandardSchemaV1 } from "../adapters/codecs/standard-schema";
import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import { waitForHydration } from "../testing/wait-for-hydration";
import {
  createMigrationChain,
  createStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type {
  CrossTabStorageEvent,
  PersistOptions,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "./persist-core";

interface Notes {
  notes: string[];
}

/** A page of the browser: what `window` tells it. */
class Page extends EventTarget {
  /** Another tab has changed the storage. */
  hear(event: CrossTabStorageEvent) {
    this.dispatchEvent(Object.assign(new Event("storage"), event));
  }
  /** Someone comes back to this tab. */
  look() {
    this.dispatchEvent(new Event("focus"));
  }
}

const world = globalThis as { window?: unknown; document?: unknown };
const before = world.window;
const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

describe("a tab that is older than what is saved", () => {
  let memory: MemoryStorage;
  let page: Page;

  const open = async (
    options: Partial<PersistOptions<Notes>> = {},
    backend: StateStorage = memory,
  ) => {
    const source = createMockSource<Notes>({ notes: [] });
    const heard: string[] = [];
    const api = persistSource(source, {
      name: "notes",
      version: 1,
      storage: createStorage<Notes>(() => backend, jsonCodec()),
      onError: (_, { phase }) => heard.push(phase),
      onOutdated: () => heard.push("outdated"),
      ...options,
    });
    if (!options.skipHydration) await waitForHydration(api.hasHydrated);
    return { api, heard, source };
  };
  /** The new version of the app, in another tab. */
  const saveNewer = (timestamp = 1) =>
    memory.setItem(
      "notes",
      `{"state":{"pages":["a","b","c"]},"version":2,"timestamp":${timestamp}}`,
    );
  const saved = () => JSON.parse(memory.getItem("notes")!);
  const tell = () =>
    page.hear({
      key: "notes",
      newValue: memory.getItem("notes"),
      storageArea: memory,
    });

  beforeEach(() => {
    memory = new MemoryStorage();
    page = new Page();
    world.window = page;
  });
  afterEach(() => {
    world.window = before;
    delete world.document;
  });

  it("stops saving, and says so once", async () => {
    const { api, heard, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    expect(saved().version).toBe(1);
    saveNewer();
    tell();
    tell();
    await settle();
    source.setState(() => ({ notes: ["y"] }));
    expect(saved().state).toEqual({ pages: ["a", "b", "c"] });
    expect(heard).toEqual(["outdated"]);
    expect(api.getSaveStatus()).toBe("failed");
    expect(await api.flush()).toBe(false);
    expect(source.getState()).toEqual({ notes: ["y"] });
  });

  it("stops with `crossTab` too, and doesn’t migrate backwards", async () => {
    let migrated = 0;
    const { heard, source } = await open({
      crossTab: true,
      migrate: (state) => {
        migrated++;
        return state as Notes;
      },
    });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    await settle();
    source.setState(() => ({ notes: ["y"] }));
    expect(saved().version).toBe(2);
    expect(migrated).toBe(0);
    expect(heard).toEqual(["outdated"]);
    expect(source.getState()).toEqual({ notes: ["y"] });
  });

  it("looks again when someone comes back, for storages without events", async () => {
    const later: StateStorage = {
      getItem: async (name) => memory.getItem(name),
      setItem: async (name, value) => memory.setItem(name, value),
      removeItem: async (name) => memory.removeItem(name),
    };
    const source = createMockSource<Notes>({ notes: [] });
    const heard: string[] = [];
    const api = persistSource(source, {
      name: "notes",
      version: 1,
      storage: createStorage<Notes>(() => later, jsonCodec()),
      onOutdated: () => heard.push("outdated"),
    });
    await settle();
    expect(api.hasHydrated()).toBe(true);
    saveNewer();
    page.look();
    await settle();
    source.setState(() => ({ notes: ["y"] }));
    await settle();
    expect(saved().version).toBe(2);
    expect(heard).toEqual(["outdated"]);
  });

  it("drops a change that waits for `throttleMs`, also at `destroy`", async () => {
    const { api, source } = await open({ throttleMs: 20 });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    await settle();
    expect(api.getSaveStatus()).toBe("failed");
    source.setState(() => ({ notes: ["y"] }));
    await new Promise((resolve) => setTimeout(resolve, 40));
    api.destroy();
    expect(saved().version).toBe(2);
  });

  it("doesn’t delete the newer entry with `skipPersist`, but `clearStorage` does", async () => {
    const { api, source } = await open({
      skipPersist: ({ notes }) => notes.length === 0,
    });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    await settle();
    source.setState(() => ({ notes: [] }));
    expect(saved().version).toBe(2);
    await api.clearStorage();
    expect(memory.getItem("notes")).toBeNull();
  });

  it("goes on saving when the app starts with newer data, as after a rollback", async () => {
    saveNewer();
    const { heard, source } = await open();
    expect(heard).toEqual(["migrate"]);
    page.look();
    await settle();
    source.setState(() => ({ notes: ["x"] }));
    expect(saved()).toMatchObject({ version: 1, state: { notes: ["x"] } });
    page.look();
    await settle();
    source.setState(() => ({ notes: ["y"] }));
    expect(saved().state).toEqual({ notes: ["y"] });
    expect(heard).toEqual(["migrate"]);
  });

  it("leaves `onNewer: discard` at the start as it was", async () => {
    saveNewer();
    const { heard } = await open({
      migrate: createMigrationChain<Notes>({
        version: 1,
        steps: { 0: (state) => state },
        onNewer: "discard",
      }),
    });
    expect(saved().version).toBe(1);
    expect(heard).toEqual([]);
  });

  it("isn’t about another entry, an older one, or one without a version", async () => {
    const { heard, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    page.hear({ key: "other", newValue: "{}", storageArea: memory });
    for (const entry of ['{"state":{},"version":0}', '{"state":{}}', "{{{"]) {
      memory.setItem("notes", entry);
      tell();
    }
    memory.removeItem("notes");
    tell();
    await settle();
    source.setState(() => ({ notes: ["y"] }));
    expect(saved().state).toEqual({ notes: ["y"] });
    expect(heard).toEqual([]);
  });

  it("stays stopped with another name, and starts anew with another version", async () => {
    const { api, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    await settle();
    api.setOptions({ name: "notes:bob" });
    source.setState(() => ({ notes: ["bob"] }));
    expect(memory.getItem("notes:bob")).toBeNull();
    expect(api.getSaveStatus()).toBe("failed");
    api.setOptions({ version: 2 });
    source.setState(() => ({ notes: ["bob"] }));
    expect(memory.getItem("notes:bob")).toContain("bob");
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("stays stopped with another storage", async () => {
    const { api, heard, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    const other = new MemoryStorage();
    const theirs = '{"state":{"pages":["bob"]},"version":2}';
    other.setItem("notes", theirs);
    api.setOptions({ storage: createStorage<Notes>(() => other, jsonCodec()) });
    await api.rehydrate();
    source.setState(() => ({ notes: ["y"] }));
    await settle();
    expect(other.getItem("notes")).toBe(theirs);
    expect(api.getSaveStatus()).toBe("failed");
    expect(heard).toHaveLength(1);
  });

  it("says which name it was, and waits for a load that `onOutdated` starts", async () => {
    const errors: string[] = [];
    const { api, source } = await open({
      onError: (error) => errors.push((error as Error).message),
      onOutdated: () => {
        api.setOptions({ name: "notes:2", version: 2 });
        void api.rehydrate();
        expect(api.hasHydrated()).toBe(false);
      },
    });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    await api.rehydrate();
    await settle();
    expect(api.hasHydrated()).toBe(true);
    expect(errors).toEqual([]);
  });

  it("listens to nothing after `destroy`", async () => {
    let listening = 0;
    const add = page.addEventListener.bind(page);
    const remove = page.removeEventListener.bind(page);
    page.addEventListener = (...all: Parameters<typeof add>) => {
      listening++;
      add(...all);
    };
    page.removeEventListener = (...all: Parameters<typeof remove>) => {
      listening--;
      remove(...all);
    };
    const { api } = await open({ crossTab: true });
    expect(listening).toBeGreaterThan(0);
    api.destroy();
    expect(listening).toBe(0);
  });

  const slow = (time: number): StateStorage => ({
    getItem: async (name) => {
      const value = memory.getItem(name);
      await new Promise((resolve) => setTimeout(resolve, time));
      return value;
    },
    setItem: async (name, value) => memory.setItem(name, value),
    removeItem: async (name) => memory.removeItem(name),
  });
  const wait = (time: number) =>
    new Promise((resolve) => setTimeout(resolve, time));

  /** A schema of version 1: it knows nothing of the shape that version 2 saves. */
  const schema: StandardSchemaV1<unknown, Notes> = {
    "~standard": {
      version: 1,
      vendor: "test",
      validate: (value) =>
        Array.isArray((value as Partial<Notes>)?.notes)
          ? { value: value as Notes }
          : { issues: [{ message: "no notes" }] },
    },
  };
  const clean = { clearCorruptOnFailure: true };
  const readers: Record<string, () => PersistStorage<Notes> | undefined> = {
    "a codec with a schema": () =>
      createStorage(() => memory, standardSchemaCodec(schema), clean),
    "a storage with a schema": () =>
      createStandardSchemaStorage(() => memory, schema, clean),
    "an async storage with a schema": () =>
      createStandardSchemaStorageAsync(() => memory, schema, clean),
  };
  for (const [reader, make] of Object.entries(readers)) {
    for (const crossTab of [false, true]) {
      it(`meets a shape it can’t read, with ${reader}${crossTab ? " and `crossTab`" : ""}`, async () => {
        const { heard, source } = await open({
          storage: make(),
          crossTab,
          onError: () => {},
        });
        source.setState(() => ({ notes: ["x"] }));
        await settle();
        saveNewer();
        tell();
        await settle();
        expect(saved().state).toEqual({ pages: ["a", "b", "c"] });
        expect(heard).toEqual(["outdated"]);
        source.setState(() => ({ notes: ["y"] }));
        await settle();
        expect(saved().version).toBe(2);
      });
    }
  }

  it("never deletes what it can’t read at all while it looks", async () => {
    const { source } = await open({
      storage: createStorage<Notes>(() => memory, jsonCodec(), clean),
    });
    source.setState(() => ({ notes: ["x"] }));
    memory.setItem("notes", "compressed");
    tell();
    page.look();
    await settle();
    expect(memory.getItem("notes")).toBe("compressed");
  });

  it("never makes a change wait, also while a slow storage still answers", async () => {
    const { api, heard, source } = await open(
      { skipHydration: true },
      slow(20),
    );
    await api.rehydrate();
    page.look();
    source.setState(() => ({ notes: ["y"] }));
    expect(memory.getItem("notes")).toContain('["y"]');
    expect(await api.flush()).toBe(true);
    await wait(40);
    expect(heard).toEqual([]);
    expect(api.getSaveStatus()).toBe("saved");
  });

  it("stops a `retryWrite`, and a change that waits, in a tab nobody sees", async () => {
    world.document = { visibilityState: "hidden" };
    const full = memory.setItem;
    const { source } = await open({
      onError: () => {},
      retryWrite: async ({ state }) => {
        await wait(20);
        return state;
      },
    });
    memory.setItem = () => {
      throw new Error("full");
    };
    source.setState(() => ({ notes: ["x"] }));
    memory.setItem = full;
    saveNewer();
    tell();
    await wait(40);
    expect(saved().version).toBe(2);
  });

  const starts: [string, Partial<PersistOptions<Notes>>][] = [
    ["no `migrate`", {}],
    ["a schema that rejects it", { storage: undefined }],
  ];
  for (const [what, options] of starts) {
    for (const time of [0, 5]) {
      it(`saves after a rollback with ${what}${time ? " and a slow storage" : ""}, whatever it looks at first`, async () => {
        const backend = time ? slow(time) : memory;
        saveNewer();
        const { api, heard, source } = await open({
          skipHydration: true,
          onError: () => {},
          storage:
            "storage" in options
              ? createStandardSchemaStorage(() => backend, schema)
              : createStorage<Notes>(() => backend, jsonCodec()),
        });
        const loading = api.rehydrate();
        page.look();
        await loading;
        page.look();
        await wait(110);
        page.look();
        await wait(20);
        await api.rehydrate();
        source.setState(() => ({ notes: ["mine"] }));
        expect(await api.flush()).toBe(true);
        expect(heard).toEqual([]);
        expect(saved()).toMatchObject({
          version: 1,
          state: { notes: ["mine"] },
        });
      });
    }
  }

  it("tells a tab after a rollback when a newer one saves before it does", async () => {
    saveNewer();
    const { heard, source } = await open({ onError: () => {} });
    memory.setItem(
      "notes",
      '{"state":{"pages":["new"]},"version":2,"timestamp":2}',
    );
    tell();
    source.setState(() => ({ notes: ["x"] }));
    expect(heard).toEqual(["outdated"]);
    expect(saved().state).toEqual({ pages: ["new"] });
  });

  it("asks a storage without `peek` for the entry", async () => {
    const entries = new Map<string, unknown>();
    const storage: PersistStorage<Notes> = {
      getItem: (name) => (entries.get(name) as never) ?? null,
      setItem: (name, value) => void entries.set(name, value),
      removeItem: (name) => void entries.delete(name),
    };
    const { heard, source } = await open({ storage });
    source.setState(() => ({ notes: ["x"] }));
    entries.set("notes", { state: { pages: [] }, version: 2 });
    page.look();
    source.setState(() => ({ notes: ["y"] }));
    expect(heard).toEqual(["outdated"]);
    expect(entries.get("notes")).toMatchObject({ version: 2 });
  });

  it("hears of a newer tab while its own `migrate` still runs", async () => {
    memory.setItem("notes", '{"state":{"notes":["x"]},"version":0}');
    const { heard } = await open({
      skipHydration: true,
      migrate: async (state) => {
        saveNewer();
        tell();
        await wait(20);
        return state as Notes;
      },
    }).then(async (tab) => {
      await tab.api.rehydrate();
      return tab;
    });
    expect(saved().version).toBe(2);
    expect(heard).toEqual(["outdated"]);
  });

  it("stops the write-back of a `migrate` that is tried again and again", async () => {
    memory.setItem("notes", '{"state":{"notes":["x"]},"version":0}');
    const { setItem } = memory;
    let tries = 0;
    const { api, heard } = await open({
      skipHydration: true,
      migrate: (state) => state as Notes,
      onError: () => {},
      retryWrite: async ({ state }) => {
        tries++;
        await wait(10);
        return state;
      },
    });
    memory.setItem = () => {
      throw new Error("full");
    };
    const loading = api.rehydrate();
    await wait(5);
    memory.setItem = setItem;
    saveNewer();
    tell();
    await loading;
    await wait(30);
    expect(tries).toBe(1);
    expect(saved().version).toBe(2);
    expect(heard).toEqual(["outdated"]);
    expect(api.hasHydrated()).toBe(true);
  });

  it("starts anew with another storage, and says nothing after `destroy`", async () => {
    const { api, heard, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    const other = new MemoryStorage();
    other.setItem("notes", '{"state":{"notes":["bob"]},"version":2}');
    api.setOptions({
      storage: createStorage<Notes>(() => other, jsonCodec()),
      migrate: (state) => state as Notes,
    });
    await api.rehydrate();
    expect(source.getState()).toEqual({ notes: ["bob"] });
    expect(heard).toEqual([]);

    const late = await open({ skipHydration: true }, slow(20));
    await late.api.rehydrate();
    late.source.setState(() => ({ notes: ["y"] }));
    await late.api.flush();
    saveNewer();
    page.look();
    late.api.destroy();
    await wait(40);
    expect(late.heard).toEqual([]);
  });

  it("meets a newer version again after it has saved over one", async () => {
    saveNewer();
    const { heard, source } = await open({
      migrate: (state) => state as Notes,
    });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer(2);
    tell();
    await settle();
    expect(heard).toEqual(["outdated"]);
    expect(saved().version).toBe(2);
  });

  /** Reads and writes that overlap, as with an encrypted storage. */
  const overlapping = (read: number, write = 0): StateStorage => ({
    ...slow(read),
    getItem: async (name) => {
      const value = memory.getItem(name);
      await wait(read);
      return value;
    },
    setItem: async (name, value) => {
      await wait(write);
      memory.setItem(name, value);
    },
  });

  it("goes on after a rollback when a slow look ends after the first save", async () => {
    saveNewer();
    const { api, heard, source } = await open(
      { onError: () => {}, skipHydration: true },
      overlapping(10),
    );
    await api.rehydrate();
    source.setState(() => ({ notes: ["mine"] }));
    await api.rehydrate();
    await wait(30);
    source.setState(() => ({ notes: ["mine", "too"] }));
    await wait(10);
    expect(heard).toEqual([]);
    expect(saved().state).toEqual({ notes: ["mine", "too"] });
  });

  it("still notices a newer tab when a reload came before the start was known", async () => {
    const { api, heard, source } = await open(
      { skipHydration: true },
      overlapping(10),
    );
    void api.rehydrate();
    await wait(14);
    await api.rehydrate();
    await wait(30);
    saveNewer();
    page.look();
    await wait(30);
    source.setState(() => ({ notes: ["old"] }));
    await wait(10);
    expect(heard).toEqual(["outdated"]);
    expect(saved().version).toBe(2);
  });

  it("deletes nothing when a schema is around a storage of your own", async () => {
    for (const around of [withStandardSchema, withStandardSchemaAsync]) {
      const entries = new Map<string, StorageValue<Notes>>();
      const own: PersistStorage<Notes> = {
        getItem: (name) => entries.get(name) ?? null,
        setItem: (name, value) => void entries.set(name, value),
        removeItem: (name) => void entries.delete(name),
      };
      const { api, heard } = await open({
        storage: around(own, schema, { clearCorruptOnFailure: true }),
      });
      const newer = { state: { pages: ["a"] }, version: 2, timestamp: 3 };
      entries.set("notes", newer as unknown as StorageValue<Notes>);
      page.look();
      await settle();
      expect(entries.get("notes")?.version).toBe(2);
      expect(heard).toEqual(["outdated"]);
      api.destroy();
      // A second focus within a moment is one with the first.
      await wait(110);
    }
  });

  it("isn’t overwritten by a listener that changes the store", async () => {
    const { api, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    api.onSaveStatus((status) => {
      if (status === "failed") source.setState(() => ({ notes: ["warned"] }));
    });
    saveNewer();
    tell();
    await settle();
    expect(saved().version).toBe(2);
    expect(api.getSaveStatus()).toBe("failed");
  });

  it("loads although `peek` fails", async () => {
    memory.setItem("notes", '{"state":{"notes":["1"]},"version":1}');
    for (const peek of [
      () => {
        throw new Error("no");
      },
      () => Promise.reject(new Error("no")),
    ]) {
      const { api, heard, source } = await open({
        storage: { ...createStorage<Notes>(() => memory, jsonCodec())!, peek },
      });
      source.setState(() => ({ notes: ["lost"] }));
      memory.setItem("notes", '{"state":{"notes":["2"]},"version":1}');
      await api.rehydrate();
      expect(source.getState()).toEqual({ notes: ["2"] });
      expect(heard).toEqual([]);
      api.destroy();
    }
  });

  it("goes on after a rollback when `peek` knows only the version", async () => {
    saveNewer();
    const codec = {
      ...jsonCodec<Notes>(),
      peek: (raw: string) => ({ version: JSON.parse(raw).version as number }),
    };
    const { heard, source } = await open({
      onError: () => {},
      storage: createStorage<Notes>(() => memory, codec),
    });
    page.look();
    await settle();
    source.setState(() => ({ notes: ["mine"] }));
    expect(heard).toEqual([]);
    expect(saved().state).toEqual({ notes: ["mine"] });
  });

  it("doesn’t mix up two storages when one is swapped during a save", async () => {
    const other = new MemoryStorage();
    other.setItem(
      "notes",
      '{"state":{"notes":["b"]},"version":2,"timestamp":1}',
    );
    const { api, heard, source } = await open(
      { migrate: (state) => state as Notes, skipHydration: true },
      overlapping(0, 10),
    );
    await api.rehydrate();
    source.setState(() => ({ notes: ["a"] }));
    api.setOptions({ storage: createStorage<Notes>(() => other, jsonCodec()) });
    await wait(20);
    await api.rehydrate();
    expect(heard).toEqual([]);
    expect(source.getState()).toEqual({ notes: ["b"] });
  });

  it("doesn’t say that it is saving when it goes back to a slow save", async () => {
    const { api, source } = await open(
      { skipHydration: true },
      overlapping(1, 30),
    );
    await api.rehydrate();
    source.setState(() => ({ notes: ["x"] }));
    await api.flush();
    source.setState(() => ({ notes: ["y"] }));
    saveNewer();
    page.look();
    await wait(10);
    expect(api.getSaveStatus()).toBe("failed");
    api.setOptions({ name: "notes:2" });
    api.setOptions({ name: "notes" });
    expect(api.getSaveStatus()).toBe("failed");
    // Not into the next test.
    await wait(30);
  });

  it("waits with saving for a load that `onOutdated` starts", async () => {
    const { api, source } = await open(
      {
        migrate: (state) => state as Notes,
        onOutdated: () => {
          api.setOptions({ version: 2 });
          void api.rehydrate();
        },
        skipHydration: true,
      },
      overlapping(5),
    );
    await api.rehydrate();
    source.setState(() => ({ notes: ["x"] }));
    await api.flush();
    saveNewer();
    await api.rehydrate();
    expect(api.hasHydrated()).toBe(false);
    await api.flush();
    expect(api.hasHydrated()).toBe(true);
    expect(saved()).toMatchObject({
      state: { pages: ["a", "b", "c"] },
      version: 2,
    });
  });

  it("goes on when a load began before the first save under another name", async () => {
    const { api, heard, source } = await open(
      { onError: () => {}, skipHydration: true },
      overlapping(10, 5),
    );
    await api.rehydrate();
    memory.setItem(
      "notes:2",
      '{"state":{"notes":["b"]},"version":2,"timestamp":1}',
    );
    api.setOptions({ name: "notes:2" });
    source.setState(() => ({ notes: ["mine"] }));
    await api.rehydrate();
    source.setState(() => ({ notes: ["mine", "too"] }));
    await wait(20);
    expect(heard).toEqual([]);
    expect(JSON.parse(memory.getItem("notes:2")!).version).toBe(1);
  });

  it("looks again when it heard of a newer tab before the start was known", async () => {
    for (const crossTab of [false, true]) {
      memory.clear();
      let answer = () => {};
      const own = createStorage<Notes>(() => memory, jsonCodec())!;
      let isFirst = true;
      const { api, heard, source } = await open({
        crossTab,
        migrate: (state) => state as Notes,
        storage: {
          ...own,
          peek: async (name) => {
            const stamp = await own.getItem(name);
            if (isFirst) {
              isFirst = false;
              await new Promise<void>((resolve) => (answer = resolve));
            }
            return stamp;
          },
        },
      });
      saveNewer();
      tell();
      answer();
      await settle();
      source.setState(() => ({ notes: ["old"] }));
      await settle();
      expect(heard).toEqual(["outdated"]);
      expect(saved().version).toBe(2);
      api.destroy();
    }
  });

  it("stays `failed` when `onOutdated` changes the store during a load", async () => {
    const { api, source } = await open({
      onOutdated: () => source.setState(() => ({ notes: ["warned"] })),
    });
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    await api.rehydrate();
    expect(api.getSaveStatus()).toBe("failed");
    expect(saved().version).toBe(2);
  });

  it("remembers the start, also when a storage changes its own object", async () => {
    const entry = { state: { notes: ["a"] }, version: 2, timestamp: 1 };
    const { heard } = await open({
      onError: () => {},
      storage: {
        getItem: () => entry,
        setItem: () => {},
        removeItem: () => {},
      },
    });
    entry.timestamp = 2;
    page.look();
    await settle();
    expect(heard).toEqual(["outdated"]);
  });

  it("stops the retries of a write-back when an older one ends meanwhile", async () => {
    memory.setItem("notes", '{"state":{"notes":["a"]},"version":0}');
    let writes = 0;
    let endFirst = () => {};
    let retry = () => {};
    const { api, heard } = await open({
      skipHydration: true,
      migrate: (state) => state as Notes,
      retryWrite: async ({ state }) => {
        await new Promise<void>((resolve) => (retry = resolve));
        return state;
      },
      storage: {
        ...createStorage<Notes>(() => memory, jsonCodec())!,
        setItem: async (name, value) => {
          writes++;
          if (writes === 1)
            return new Promise<void>((resolve) => (endFirst = resolve));
          if (writes === 2) throw new Error("full");
          memory.setItem(name, JSON.stringify(value));
        },
      },
    });
    void api.rehydrate();
    await settle();
    void api.rehydrate();
    await settle();
    expect(writes).toBe(2);
    endFirst();
    await settle();
    saveNewer();
    tell();
    await settle();
    retry();
    await settle();
    expect(heard).toEqual(["outdated"]);
    expect(saved().version).toBe(2);
  });

  it("doesn’t keep a store that nobody holds, and keeps one that is held", async () => {
    const refs: WeakRef<object>[] = [];
    for (let index = 0; index < 100; index++) {
      const { source } = await open({ name: `page:${index}` });
      refs.push(new WeakRef(source));
    }
    const { heard, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    for (let round = 0; round < 3; round++) {
      await wait(10);
      Bun.gc(true);
    }
    expect(refs.filter((ref) => ref.deref()).length).toBeLessThan(50);
    saveNewer();
    tell();
    expect(heard).toEqual(["outdated"]);
    expect(source.getState()).toEqual({ notes: ["x"] });
  });

  it("takes a world with only half of a browser in it", () => {
    for (const half of [null, {}, { addEventListener() {} }]) {
      world.window = half;
      world.document = half;
      const { api } = (() => {
        const source = createMockSource<Notes>({ notes: [] });
        return {
          api: persistSource(source, {
            name: "half",
            storage: createStorage<Notes>(() => memory, jsonCodec()),
          }),
        };
      })();
      expect(() => api.destroy()).not.toThrow();
    }
  });
});
