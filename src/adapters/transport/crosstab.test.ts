import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { IDBFactory } from "fake-indexeddb";

import {
  createJSONStorage,
  createPersistRegistry,
  persistSource,
} from "../../core/persist-core";
import type {
  PersistStorage,
  StateStorage,
  StorageValue,
} from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { MemoryStorage } from "../../testing/memory-storage";
import { createMockSource } from "../../testing/mock-source";
import { until } from "../../testing/until";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { createCompressedStorage } from "../backends/compressed";
import { createEncryptedStorage } from "../backends/encrypted";
import { idbStateStorage } from "../backends/idb";
import { createBroadcastCrossTab } from "./crosstab";

function createSharedAsyncStorage<S>(
  shared: Map<string, StorageValue<S>>,
): PersistStorage<S> {
  return {
    raw: shared,
    getItem: (name) => Promise.resolve(shared.get(name) ?? null),
    setItem: (name, value) => {
      shared.set(name, value);
      return Promise.resolve();
    },
    removeItem: (name) => {
      shared.delete(name);
      return Promise.resolve();
    },
  };
}

function waitForState<T>(
  getState: () => T,
  expected: T,
  equals: (a: T, b: T) => boolean = (a, b) =>
    JSON.stringify(a) === JSON.stringify(b),
  maxTicks = 10_000,
) {
  return new Promise<void>((resolve, reject) => {
    let ticks = 0;
    const tick = () => {
      if (equals(getState(), expected)) {
        resolve();
        return;
      }
      if (++ticks > maxTicks) {
        reject(new Error("waitForState: state never matched"));
        return;
      }
      queueMicrotask(tick);
    };
    tick();
  });
}

describe("createBroadcastCrossTab", () => {
  it("returns undefined when BroadcastChannel is unavailable", () => {
    const original = globalThis.BroadcastChannel;
    try {
      // @ts-expect-error — simulating SSR / Node <18
      delete globalThis.BroadcastChannel;
      expect(
        createBroadcastCrossTab({ channelName: "missing" }),
      ).toBeUndefined();
    } finally {
      globalThis.BroadcastChannel = original;
    }
  });

  it("two tabs sync via BroadcastChannel", async () => {
    const shared = new Map<string, StorageValue<{ count: number }>>();
    const channelName = `sync-${Math.random()}`;

    const bridgeA = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;
    const bridgeB = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;

    const sourceA = createMockSource({ count: 0 });
    const sourceB = createMockSource({ count: 0 });

    const persistA = persistSource(sourceA, {
      name: "sync-key",
      storage: bridgeA.wrap(createSharedAsyncStorage(shared)),
      crossTab: true,
      crossTabEventTarget: bridgeA.crossTabEventTarget,
    });

    const persistB = persistSource(sourceB, {
      name: "sync-key",
      storage: bridgeB.wrap(createSharedAsyncStorage(shared)),
      skipHydration: true,
      crossTab: true,
      crossTabEventTarget: bridgeB.crossTabEventTarget,
    });

    await waitForHydration(persistA.hasHydrated);

    sourceA.setState(() => ({ count: 42 }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    await waitForState(() => sourceB.state, { count: 42 });

    persistA.destroy();
    persistB.destroy();
    bridgeA.close();
    bridgeB.close();
  });

  it("removeItem broadcast → receiving-tab onCrossTabRemove", async () => {
    const shared = new Map<string, StorageValue<{ count: number }>>();
    const channelName = `remove-${Math.random()}`;

    const bridgeA = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;
    const bridgeB = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;

    const sourceA = createMockSource({ count: 0 });
    const sourceB = createMockSource({ count: 0 });

    const persistA = persistSource(sourceA, {
      name: "remove-key",
      storage: bridgeA.wrap(createSharedAsyncStorage(shared)),
      crossTab: true,
      crossTabEventTarget: bridgeA.crossTabEventTarget,
    });

    let removeCalls = 0;
    const persistB = persistSource(sourceB, {
      name: "remove-key",
      storage: bridgeB.wrap(createSharedAsyncStorage(shared)),
      skipHydration: true,
      crossTab: true,
      crossTabEventTarget: bridgeB.crossTabEventTarget,
      onCrossTabRemove: () => {
        removeCalls++;
        sourceB.setState(() => ({ count: 0 }));
      },
    });

    await waitForHydration(persistA.hasHydrated);
    // Seed a non-default value so the removal is meaningful.
    sourceA.setState(() => ({ count: 7 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    await waitForHydration(persistB.hasHydrated);

    // Tab A clears → bridge posts newValue:null → tab B's onCrossTabRemove fires.
    await persistA.clearStorage();
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(removeCalls).toBe(1);

    persistA.destroy();
    persistB.destroy();
    bridgeA.close();
    bridgeB.close();
  });

  it("wrap preserves raw", () => {
    const sentinel = {};
    const storage: PersistStorage<{ x: number }> = {
      raw: sentinel,
      getItem: () => null,
      setItem: () => {},
      removeItem: () => {},
    };

    const bridge = createBroadcastCrossTab<{ x: number }>({
      channelName: "raw-test",
    })!;
    const wrapped = bridge.wrap(storage);

    expect(wrapped.raw).toBe(sentinel);
    bridge.close();
  });

  it("close stops delivery", async () => {
    const channelName = `close-${Math.random()}`;
    const bridge = createBroadcastCrossTab({ channelName })!;

    let fired = false;
    const listener = () => {
      fired = true;
    };
    bridge.crossTabEventTarget.addEventListener("storage", listener);

    bridge.close();

    const poster = new BroadcastChannel(channelName);
    poster.postMessage({
      key: "k",
      newValue: 1,
      storageArea: null,
    });
    poster.close();

    await new Promise((resolve) => setTimeout(resolve, 50));
    expect(fired).toBe(false);
  });

  it("skipPersist reset + onCrossTabRemove: no remove-echo loop across tabs", async () => {
    const shared = new Map<string, StorageValue<{ count: number }>>();
    shared.set("echo", { state: { count: 5 }, version: 0 });
    const channelName = `echo-${Math.random()}`;
    const bridgeA = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;
    const bridgeB = createBroadcastCrossTab<{ count: number }>({
      channelName,
    })!;

    let removeCallsA = 0;
    let removeCallsB = 0;
    const sourceA = createMockSource({ count: 0 });
    const sourceB = createMockSource({ count: 0 });

    const persistA = persistSource(sourceA, {
      name: "echo",
      storage: bridgeA.wrap(createSharedAsyncStorage(shared)),
      crossTab: true,
      crossTabEventTarget: bridgeA.crossTabEventTarget,
      skipPersist: (s) => s.count === 0,
      onCrossTabRemove: () => {
        removeCallsA++;
        sourceA.setState(() => ({ count: 0 }));
      },
    });
    const persistB = persistSource(sourceB, {
      name: "echo",
      storage: bridgeB.wrap(createSharedAsyncStorage(shared)),
      crossTab: true,
      crossTabEventTarget: bridgeB.crossTabEventTarget,
      skipPersist: (s) => s.count === 0,
      onCrossTabRemove: () => {
        removeCallsB++;
        sourceB.setState(() => ({ count: 0 }));
      },
    });

    await waitForHydration(persistA.hasHydrated);
    await waitForHydration(persistB.hasHydrated);
    expect(sourceA.state.count).toBe(5);
    expect(sourceB.state.count).toBe(5);

    // Tab A resets to default → skipPersist removes + broadcasts. Tab B's
    // onCrossTabRemove resets → its skipPersist removeItem finds the key already
    // absent in the shared backend → must NOT re-broadcast (would loop).
    sourceA.setState(() => ({ count: 0 }));
    await new Promise((resolve) => setTimeout(resolve, 50));

    expect(removeCallsB).toBe(1); // tab A's removal reached tab B once
    expect(removeCallsA).toBe(0); // tab B never echoed back
    expect(shared.get("echo")).toBeUndefined();

    persistA.destroy();
    persistB.destroy();
    bridgeA.close();
    bridgeB.close();
  });

  it("a failed setItem/removeItem does not broadcast", async () => {
    const channelName = `fail-${Math.random()}`;
    const bridgeA = createBroadcastCrossTab<{ x: number }>({ channelName })!;
    const bridgeB = createBroadcastCrossTab<{ x: number }>({ channelName })!;

    let posts = 0;
    bridgeB.crossTabEventTarget.addEventListener("storage", () => posts++);

    const failing: PersistStorage<{ x: number }> = {
      raw: undefined,
      getItem: () => ({ state: { x: 1 }, version: 0 }), // present → removeItem probe proceeds
      setItem: () => Promise.reject(new Error("write fail")),
      removeItem: () => Promise.reject(new Error("remove fail")),
    };
    const wrapped = bridgeA.wrap(failing);

    await expect(
      wrapped.setItem("k", { state: { x: 1 }, version: 0 }),
    ).rejects.toThrow();
    await expect(wrapped.removeItem("k")).rejects.toThrow();

    await new Promise((resolve) => setTimeout(resolve, 30));
    expect(posts).toBe(0);

    bridgeA.close();
    bridgeB.close();
  });

  it("removeEventListener stops delivery to that listener", async () => {
    const channelName = `rm-${Math.random()}`;
    const bridge = createBroadcastCrossTab({ channelName })!;
    const poster = new BroadcastChannel(channelName);

    let fired = 0;
    const listener = () => fired++;
    bridge.crossTabEventTarget.addEventListener("storage", listener);

    poster.postMessage({ key: "k", newValue: "1", storageArea: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fired).toBe(1);

    bridge.crossTabEventTarget.removeEventListener("storage", listener);
    poster.postMessage({ key: "k", newValue: "1", storageArea: null });
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(fired).toBe(1); // no second delivery after removeEventListener

    poster.close();
    bridge.close();
  });

  itImportsOnlyFromCore(new URL("./crosstab.ts", import.meta.url));
});

describe("a removal, for the other tabs", () => {
  interface State {
    text: string;
  }
  const settle = () => new Promise((resolve) => setTimeout(resolve, 20));
  const encrypted = async (backend: StateStorage) => {
    const key = await crypto.subtle.generateKey(
      { name: "AES-GCM", length: 256 },
      false,
      ["encrypt", "decrypt"],
    );
    return createEncryptedStorage(() => backend, { key })!;
  };
  const compressed = async (backend: StateStorage) =>
    createCompressedStorage(() => backend)!;
  const wrappers: Record<
    string,
    (backend: StateStorage) => Promise<StateStorage>
  > = {
    "a storage as it is": async (backend) => backend,
    "an encrypted one": encrypted,
    "a compressed one": compressed,
    "one that is both": async (backend) => encrypted(await compressed(backend)),
    IndexedDB: async () => {
      return idbStateStorage([`removals-${Math.random()}`, "entries"]);
    },
  };

  const before = Object.getOwnPropertyDescriptor(globalThis, "indexedDB");
  beforeAll(() => {
    Object.defineProperty(globalThis, "indexedDB", {
      configurable: true,
      value: new IDBFactory(),
    });
  });
  afterAll(() => {
    if (before) Object.defineProperty(globalThis, "indexedDB", before);
    else Reflect.deleteProperty(globalThis, "indexedDB");
  });

  const open = async (wrap: (typeof wrappers)[string]) => {
    const channelName = `removal-${Math.random()}`;
    const { postMessage } = BroadcastChannel.prototype;
    const sent: string[] = [];
    // Bun hears a message only later. What counts is what was sent before the page goes.
    BroadcastChannel.prototype.postMessage = function (message) {
      sent.push(`${message.key} ${message.newValue ?? "is removed"}`);
      postMessage.call(this, message);
    };
    const tabs = createBroadcastCrossTab<State>({ channelName })!;
    const backend = await wrap(new MemoryStorage());
    const bare = createJSONStorage<State>(() => backend)!;
    return {
      bare,
      sent,
      storage: tabs.wrap(bare),
      close: () => {
        tabs.close();
        BroadcastChannel.prototype.postMessage = postMessage;
      },
    };
  };

  for (const [name, wrap] of Object.entries(wrappers)) {
    describe(`in ${name}`, () => {
      it("is sent before `clearAll` is over, as the page may be left then", async () => {
        for (const isJustChanged of [false, true]) {
          const { close, sent, storage } = await open(wrap);
          const registry = createPersistRegistry();
          const source = createMockSource<State>({ text: "" });
          const saved = persistSource(source, {
            name: "app",
            storage,
            registry,
          });
          await saved.flush();
          source.setState(() => ({ text: "secret" }));
          if (!isJustChanged) await settle();
          sent.length = 0;
          await registry.clearAll();
          expect(sent.at(-1)).toBe("app is removed");
          await settle();
          expect(await storage.getItem("app")).toBeNull();
          saved.destroy();
          close();
        }
      });

      it("is sent when this tab hasn’t saved it, also during the load", async () => {
        for (const isLoaded of [false, true]) {
          const { bare, close, sent, storage } = await open(wrap);
          await bare.setItem("app", { state: { text: "secret" }, version: 0 });
          const registry = createPersistRegistry();
          const saved = persistSource(createMockSource<State>({ text: "" }), {
            name: "app",
            storage,
            registry,
          });
          if (isLoaded) await saved.flush();
          await registry.clearAll();
          expect(sent).toEqual(["app is removed"]);
          expect(await bare.getItem("app")).toBeNull();
          saved.destroy();
          close();
        }
      });

      it("isn’t sent when there was nothing", async () => {
        const { close, sent, storage } = await open(wrap);
        await storage.removeItem("app");
        await storage.setItem("app", { state: { text: "" }, version: 0 });
        await storage.removeItem("app");
        await storage.removeItem("app");
        await settle();
        expect(sent).toEqual(["app 1", "app is removed"]);
        close();
      });
    });
  }

  it("isn’t sent when it fails, and only the one who asked hears of that", async () => {
    const { close, sent, storage } = await open(async () => ({
      getItem: () => '{"state":{"text":"there"},"version":0}',
      setItem() {},
      removeItem: () => Promise.reject(new Error("blocked")),
    }));
    await expect(Promise.resolve(storage.removeItem("app"))).rejects.toThrow(
      "blocked",
    );
    await settle();
    expect(sent).toEqual([]);
    close();
  });

  it("isn’t sent when there was only a save that failed", async () => {
    const full = () => {
      throw new Error("full");
    };
    for (const setItem of [full, async () => full()]) {
      const memory = new MemoryStorage();
      const { close, sent, storage } = await open(async () => ({
        getItem: (name) => memory.getItem(name),
        setItem,
        removeItem: (name) => memory.removeItem(name),
      }));
      const save = async () =>
        storage.setItem("app", { state: { text: "x" }, version: 0 });
      await expect(save()).rejects.toThrow("full");
      await settle();
      await storage.removeItem("app");
      await settle();
      expect(sent).toEqual([]);
      close();
    }
  });

  it("is sent when an older save fails while a newer one is on its way", async () => {
    const ends: ((error?: Error) => void)[] = [];
    const { close, sent, storage } = await open(async () => ({
      getItem: () => null, // the newer one isn't there yet
      setItem: () =>
        new Promise<void>((resolve, reject) => {
          ends.push((error) => (error ? reject(error) : resolve()));
        }),
      removeItem() {},
    }));
    const entry = { state: { text: "x" }, version: 0 };
    const older = Promise.resolve(storage.setItem("app", entry));
    void storage.setItem("app", entry);
    ends[0]!(new Error("full"));
    await expect(older).rejects.toThrow("full");
    await settle();
    await storage.removeItem("app");
    expect(sent).toEqual(["app is removed"]);
    ends[1]!();
    close();
  });

  it("is sent when nobody can read what is there", async () => {
    const { close, sent, storage } = await open(async () => ({
      getItem: () => {
        throw new Error("unreadable");
      },
      setItem() {},
      removeItem() {},
    }));
    await storage.removeItem("app");
    expect(sent).toEqual(["app is removed"]);
    close();
  });

  it("makes no loop, when each tab answers it with another one", async () => {
    for (const [name, wrap] of Object.entries(wrappers)) {
      const backend = await wrap(new MemoryStorage());
      const channelName = `loop-${Math.random()}`;
      const heard: string[] = [];
      const start = (tab: string, isSkipping: boolean) => {
        const tabs = createBroadcastCrossTab<State>({ channelName })!;
        const registry = createPersistRegistry();
        const source = createMockSource<State>({ text: "" });
        const saved = persistSource(source, {
          name: "app",
          storage: tabs.wrap(createJSONStorage<State>(() => backend)!),
          crossTab: true,
          crossTabEventTarget: tabs.crossTabEventTarget,
          registry,
          ...(isSkipping && { skipPersist: ({ text }: State) => text === "" }),
          onCrossTabRemove: () => {
            heard.push(tab);
            if (heard.length > 20) return;
            if (isSkipping) return source.setState(() => ({ text: "" }));
            // Loads the page anew, and that clears everything as it starts.
            saved.destroy();
            tabs.close();
            void start(tab, false).registry.clearAll();
          },
        });
        return { registry, saved, source, tabs };
      };
      for (const isSkipping of [true, false]) {
        heard.length = 0;
        const [one, two] = [start("one", isSkipping), start("two", isSkipping)];
        await Promise.all([one.saved.flush(), two.saved.flush()]);
        one.source.setState(() => ({ text: "x" }));
        await until(() => two.source.state.text === "x");
        expect(two.source.state.text).toBe("x");
        two.source.setState(() => ({ text: "y" }));
        await until(() => one.source.state.text === "y");
        expect(one.source.state.text).toBe("y");
        if (isSkipping) one.source.setState(() => ({ text: "" }));
        else await one.registry.clearAll();
        await until(() => heard.length > 0);
        // An answer would come in this time.
        await settle();
        await settle();
        expect(heard, `${name}, skipping: ${isSkipping}`).toEqual(["two"]);
        for (const { saved, tabs } of [one, two]) {
          saved.destroy();
          tabs.close();
        }
      }
    }
  });
});
