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

  it("keeps a waiting change made right after the start", async () => {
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
    // Both tabs change right after the start, before any load has settled.
    a.set({ draft: "hello" });
    b.set({ messages: ["hi"] });
    await b.messages.flush();
    await b.draft.flush();
    await settle(10);

    expect(a.read().draft).toBe("hello");
    expect(await a.draft.flush()).toBe(true);
    const saved = JSON.parse(place.read("app:draft")!) as {
      state: { draft: string };
    };
    expect(saved.state.draft).toBe("hello");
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
