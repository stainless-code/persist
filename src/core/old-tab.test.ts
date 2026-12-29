import { afterEach, beforeEach, describe, expect, it } from "bun:test";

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
  StateStorage,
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

const world = globalThis as { window?: unknown };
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
  const saveNewer = () =>
    memory.setItem(
      "notes",
      '{"state":{"pages":["a","b","c"]},"version":2,"timestamp":1}',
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

  it("starts anew with another name", async () => {
    const { api, source } = await open();
    source.setState(() => ({ notes: ["x"] }));
    saveNewer();
    tell();
    await settle();
    api.setOptions({ name: "notes:bob" });
    source.setState(() => ({ notes: ["bob"] }));
    expect(memory.getItem("notes:bob")).toContain("bob");
    expect(api.getSaveStatus()).toBe("saved");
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
});
