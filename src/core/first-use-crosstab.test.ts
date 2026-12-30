import { describe, expect, it } from "bun:test";

import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import { createJSONStorage, persistSource } from "./persist-core";
import type {
  CrossTabEventTarget,
  CrossTabStorageEvent,
  PersistStorage,
  StateStorage,
} from "./persist-core";

const settle = (ms = 30) => new Promise((resolve) => setTimeout(resolve, ms));

/** A page where two tabs share one storage and hear each other's writes. */
const createPlace = () => {
  const backend = new MemoryStorage();
  const writes: string[] = [];
  const tabs = new Set<Set<(event: CrossTabStorageEvent) => void>>();
  return {
    writes,
    read: (name: string) => backend.getItem(name),
    openTab() {
      const mine = new Set<(event: CrossTabStorageEvent) => void>();
      tabs.add(mine);
      const tell = (key: string, isThere: boolean) => {
        setTimeout(() => {
          for (const others of tabs) {
            if (others === mine) continue;
            for (const hear of others)
              hear({
                key,
                newValue: isThere ? "1" : null,
                storageArea: null,
              });
          }
        }, 1);
      };
      const storage: StateStorage = {
        getItem: (name) => backend.getItem(name),
        setItem(name, raw) {
          writes.push(name);
          backend.setItem(name, raw);
          tell(name, true);
        },
        removeItem(name) {
          writes.push(`remove ${name}`);
          backend.removeItem(name);
          tell(name, false);
        },
      };
      const target: CrossTabEventTarget = {
        addEventListener: (_type, listener) => void mine.add(listener),
        removeEventListener: (_type, listener) => void mine.delete(listener),
      };
      return {
        storage: <T>() =>
          createJSONStorage<T>(() => storage)! as PersistStorage<T>,
        target,
      };
    },
  };
};

interface State {
  draft: string;
  messages: string[];
  theme: string;
  /** Never saved. */
  ui: number;
}

const createTabState = () => {
  const source = createMockSource<State>({
    draft: "",
    messages: [],
    theme: "light",
    ui: 0,
  });
  return {
    source,
    read: () => source.state,
    set: (patch: Partial<State>) =>
      source.setState((all) => ({ ...all, ...patch })),
  };
};

describe("first use with two tabs", () => {
  it("keeps a waiting change when the other tab changes another part", async () => {
    const place = createPlace();
    const open = () => {
      const { storage, target } = place.openTab();
      const tab = createTabState();
      const shared = {
        crossTab: true,
        crossTabEventTarget: target,
        throttleMs: 60_000,
        onError() {},
      };
      const draft = persistSource(tab.source, {
        ...shared,
        name: "app:draft",
        partialize: ({ draft }) => ({ draft }),
        storage: storage<{ draft: string }>(),
      });
      const messages = persistSource(tab.source, {
        ...shared,
        name: "app:messages",
        partialize: ({ messages }) => ({ messages }),
        storage: storage<{ messages: string[] }>(),
      });
      return { ...tab, draft, messages };
    };

    const a = open();
    const b = open();
    await a.draft.flush();
    await a.messages.flush();
    await b.draft.flush();
    await b.messages.flush();

    // A change in one tab waits for `throttleMs`.
    a.set({ draft: "hello" });
    // The other tab changes another part, and both parts save.
    b.set({ messages: ["hi"] });
    await b.messages.flush();
    await b.draft.flush();
    await settle(10);

    expect(a.read().draft).toBe("hello");
    expect(a.read().messages).toEqual(["hi"]);

    // The waiting change is still saved when its time comes.
    expect(await a.draft.flush()).toBe(true);
    const saved = JSON.parse(place.read("app:draft")!) as {
      state: { draft: string };
    };
    expect(saved.state.draft).toBe("hello");
  });

  it("saves a random value made at the start, so a reload keeps it", async () => {
    const place = createPlace();
    const firstId = crypto.randomUUID();
    const open = (id: string) => {
      const { storage, target } = place.openTab();
      const source = createMockSource({ id, theme: "light" });
      const shared = {
        crossTab: true,
        crossTabEventTarget: target,
        onError() {},
      };
      const idPart = persistSource(source, {
        ...shared,
        name: "app:id",
        partialize: ({ id: value }) => ({ id: value }),
        storage: storage<{ id: string }>(),
      });
      const themePart = persistSource(source, {
        ...shared,
        name: "app:theme",
        partialize: ({ theme }) => ({ theme }),
        storage: storage<{ theme: string }>(),
      });
      return {
        idPart,
        themePart,
        read: () => source.state,
        set: (patch: Partial<{ id: string; theme: string }>) =>
          source.setState((all) => ({ ...all, ...patch })),
      };
    };

    const first = open(firstId);
    await first.idPart.flush();
    await first.themePart.flush();

    // A change of another part saves the value made at the start with it.
    first.set({ theme: "dark" });
    await first.themePart.flush();
    await settle(10);
    expect(place.read("app:id")).not.toBeNull();

    // Reload: the app makes a new random id, and the saved one comes back.
    const reloaded = open(crypto.randomUUID());
    await reloaded.idPart.flush();
    await settle(10);
    expect(reloaded.read().id).toBe(firstId);
  });

  /** Two tabs with one part, and a change waits until `flush()`. */
  const openTwo = async () => {
    const place = createPlace();
    const open = async () => {
      const { storage, target } = place.openTab();
      const tab = createTabState();
      const api = persistSource(tab.source, {
        name: "app:settings",
        partialize: ({ theme, draft }) => ({ theme, draft }),
        storage: storage<{ theme: string; draft: string }>(),
        crossTab: true,
        crossTabEventTarget: target,
        throttleMs: 60_000,
        onError() {},
      });
      await api.flush();
      await settle(5);
      return { ...tab, api };
    };
    return { a: await open(), b: await open(), place };
  };

  it("follows another tab that goes back to the start value", async () => {
    const { a, b } = await openTwo();
    a.set({ theme: "dark" });
    await a.api.flush();
    await settle(10);
    expect(b.read().theme).toBe("dark");
    a.set({ theme: "light" });
    await a.api.flush();
    await settle(10);
    expect(b.read().theme).toBe("light");
    // Also when a change waits there: "light" is news for it, and wins as before.
    a.set({ theme: "dark" });
    await a.api.flush();
    await settle(10);
    b.set({ draft: "waits" });
    a.set({ theme: "light" });
    await a.api.flush();
    await settle(10);
    expect(b.read()).toMatchObject({ theme: "light", draft: "" });
  });

  it("still lets the app drop a waiting change with `rehydrate()`", async () => {
    const { a, b } = await openTwo();
    a.set({ theme: "dark" });
    await a.api.flush();
    await settle(10);
    b.set({ draft: "not that" });
    await b.api.rehydrate();
    expect(b.read()).toMatchObject({ theme: "dark", draft: "" });
  });

  it("keeps a waiting change when another tab saves the same once more", async () => {
    const { a, b, place } = await openTwo();
    a.set({ theme: "dark" });
    await a.api.flush();
    await settle(10);
    b.set({ draft: "waits" });
    // As with `maxAge`, which starts the time again.
    const again = JSON.parse(place.read("app:settings")!);
    a.api.getOptions().storage!.setItem("app:settings", {
      ...again,
      timestamp: again.timestamp + 1000,
    });
    await settle(10);
    expect(b.read()).toMatchObject({ theme: "dark", draft: "waits" });
    expect(await b.api.flush()).toBe(true);
    await settle(10);
    expect(a.read()).toMatchObject({ theme: "dark", draft: "waits" });
  });

  it("knows the new time of an entry that has nothing new in it", async () => {
    const { a, b, place } = await openTwo();
    a.set({ theme: "dark" });
    await a.api.flush();
    await settle(10);
    const again = JSON.parse(place.read("app:settings")!);
    a.api.getOptions().storage!.setItem("app:settings", {
      ...again,
      timestamp: again.timestamp - 60_000,
    });
    await settle(10);
    // A change of something else starts the time of `maxAge` again.
    b.api.setOptions({ maxAge: 100_000 });
    b.set({ ui: 1 });
    await b.api.flush();
    await settle(10);
    expect(JSON.parse(place.read("app:settings")!).timestamp).toBeGreaterThan(
      again.timestamp - 1,
    );
  });

  it.each([
    ["another tab starts", false],
    ["has found nothing", true],
  ])("shows what is saved after a first load that %s", async (_, isAlone) => {
    const place = createPlace();
    const open = (skipHydration: boolean) => {
      const { storage, target } = place.openTab();
      const tab = createTabState();
      const api = persistSource(tab.source, {
        name: "app:settings",
        partialize: ({ theme, draft }) => ({ theme, draft }),
        storage: storage<{ theme: string; draft: string }>(),
        crossTab: true,
        crossTabEventTarget: target,
        skipHydration,
        onError() {},
      });
      return { ...tab, api };
    };
    const a = open(true);
    const b = open(false);
    await settle(5);
    // It waits nowhere, since nothing is saved before the first load.
    a.set({ draft: "hello" });
    if (isAlone) await a.api.rehydrate();
    // Saves the start values of both.
    b.set({ ui: 1 });
    await b.api.flush();
    await settle(10);
    expect(await a.api.flush()).toBe(true);
    const saved = JSON.parse(place.read("app:settings")!).state.draft;
    expect(a.read().draft).toBe(saved);
    expect(b.read().draft).toBe(saved);
  });

  it("does not save over a newer change after a load that found nothing new", async () => {
    let entry: string | null = null;
    const reads: (() => void)[] = [];
    let isSlow = false;
    const open = () => {
      const hear = new Set<(event: CrossTabStorageEvent) => void>();
      const tab = createTabState();
      let reading = 0;
      const api = persistSource(tab.source, {
        name: "app:settings",
        // Differs with each read, such as a time.
        partialize: ({ theme, draft }) => ({ theme, draft, read: ++reading }),
        storage: createJSONStorage<{ theme: string; draft: string }>(() => ({
          getItem: async () => {
            const found = entry;
            if (isSlow) await new Promise<void>((go) => reads.push(go));
            return found;
          },
          setItem: async (_name, raw) => void (entry = raw),
          removeItem: async () => void (entry = null),
        }))! as PersistStorage<{ theme: string; draft: string }>,
        crossTab: true,
        crossTabEventTarget: {
          addEventListener: (_type, listener) => void hear.add(listener),
          removeEventListener: (_type, listener) => void hear.delete(listener),
        },
        onError() {},
      });
      const tell = () => {
        for (const listener of hear)
          listener({ key: "app:settings", newValue: "1", storageArea: null });
      };
      return { ...tab, api, tell };
    };
    const a = open();
    const b = open();
    await settle(5);
    a.set({ theme: "dark" });
    await a.api.flush();
    // A hears late of an older save of B, and finds its own entry.
    isSlow = true;
    a.tell();
    await settle(2);
    // The first read is only a look. The second one is on its way when B saves.
    reads.shift()!();
    await settle(2);
    expect(reads).toHaveLength(1);
    b.set({ theme: "dark", draft: "newer" });
    await b.api.flush();
    isSlow = false;
    reads.shift()!();
    await settle(10);
    expect(JSON.parse(entry!).state.draft).toBe("newer");
  });

  it("loads a value that this tab could not save itself", async () => {
    let entry: string | null = null;
    let isFull = false;
    const hear = new Set<(event: CrossTabStorageEvent) => void>();
    const tab = createTabState();
    const api = persistSource(tab.source, {
      name: "app:settings",
      partialize: ({ theme }) => ({ theme }),
      storage: createJSONStorage<{ theme: string }>(() => ({
        getItem: () => entry,
        async setItem(_name, raw) {
          if (isFull) throw new Error("full");
          entry = raw;
        },
        removeItem: () => void (entry = null),
      }))! as PersistStorage<{ theme: string }>,
      crossTab: true,
      crossTabEventTarget: {
        addEventListener: (_type, listener) => void hear.add(listener),
        removeEventListener: (_type, listener) => void hear.delete(listener),
      },
      throttleMs: 60_000,
      onError() {},
    });
    await settle(5);
    isFull = true;
    tab.set({ theme: "dark" });
    expect(await api.flush()).toBe(false);
    tab.set({ theme: "light" });
    // Another tab has saved "dark" in the meantime.
    entry = JSON.stringify({
      state: { theme: "dark" },
      version: 0,
      timestamp: Date.now() + 1,
    });
    for (const listener of hear)
      listener({ key: "app:settings", newValue: "1", storageArea: null });
    await settle(10);
    expect(tab.read().theme).toBe("dark");
  });

  it("migrates an old entry that another tab saves once more", async () => {
    const place = createPlace();
    const { storage, target } = place.openTab();
    const other = place.openTab().storage<object>();
    const part = storage<{ theme: string }>();
    const old = { state: { theme: "light" }, version: 0, timestamp: 1 };
    other.setItem("app:settings", old);
    const tab = createTabState();
    const api = persistSource(tab.source, {
      name: "app:settings",
      partialize: ({ theme }) => ({ theme }),
      storage: part,
      crossTab: true,
      crossTabEventTarget: target,
      onError() {},
    });
    await settle(10);
    api.setOptions({ version: 1, migrate: () => ({ theme: "new" }) });
    other.setItem("app:settings", old);
    await settle(10);
    expect(tab.read().theme).toBe("new");
    expect(JSON.parse(place.read("app:settings")!)).toMatchObject({
      state: { theme: "new" },
      version: 1,
    });
  });

  it("treats an expired entry of the start values as no news", async () => {
    const place = createPlace();
    const { storage, target } = place.openTab();
    const part = storage<{ theme: string }>();
    part.setItem("app:settings", {
      state: { theme: "light" },
      version: 0,
      timestamp: Date.now() - 10_000,
    });
    const tab = createTabState();
    const api = persistSource(tab.source, {
      name: "app:settings",
      partialize: ({ theme }) => ({ theme }),
      storage: part,
      crossTab: true,
      crossTabEventTarget: target,
      throttleMs: 60_000,
      maxAge: 1_000,
      onError() {},
    });

    // A change right after the start waits while the expired entry is removed.
    tab.set({ theme: "dark" });
    await settle(10);
    expect(tab.read().theme).toBe("dark");
    expect(await api.flush()).toBe(true);
    const saved = JSON.parse(place.read("app:settings")!) as {
      state: { theme: string };
    };
    expect(saved.state.theme).toBe("dark");
  });
});
