import { afterAll, beforeAll, describe, expect, it } from "bun:test";

import { IDBFactory } from "fake-indexeddb";

import {
  createStorage,
  jsonCodec,
  persistSource,
} from "../../core/persist-core";
import type {
  CrossTabEventTarget,
  CrossTabStorageEvent,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "../../core/persist-core";
import { MemoryStorage } from "../../testing/memory-storage";
import { createMockSource } from "../../testing/mock-source";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { idbStateStorage } from "../backends/idb";
import { createBroadcastCrossTab } from "./crosstab";

interface State {
  filters: string[];
}

const wait = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const settle = () => wait(120);

/** Holds back removal events, as a busy tab hears them late. */
function delayRemovals(
  target: CrossTabEventTarget,
  ms: number,
): CrossTabEventTarget {
  const wrapped = new Map<unknown, unknown>();
  return {
    addEventListener(type, listener) {
      let pending: CrossTabStorageEvent[] = [];
      let timer: ReturnType<typeof setTimeout> | undefined;
      const flush = () => {
        timer = undefined;
        const all = pending;
        pending = [];
        for (const event of all) listener(event);
      };
      const slow = (event: CrossTabStorageEvent) => {
        // Events arrive in order: a write after a removal waits for it, as in a busy tab.
        if (pending.length > 0 || event.newValue === null) {
          pending.push(event);
          timer ??= setTimeout(flush, ms);
          return;
        }
        listener(event);
      };
      wrapped.set(listener, slow);
      target.addEventListener(type, slow as typeof listener);
    },
    removeEventListener(type, listener) {
      const slow = wrapped.get(listener);
      if (slow) {
        target.removeEventListener(type, slow as typeof listener);
        wrapped.delete(listener);
      }
    },
  };
}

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

describe("a reset that another tab hears (the guide’s recipe)", () => {
  const open = async (options: {
    delayRemovalMs?: number;
    withRemove?: boolean;
  }) => {
    const db = `reset-${Math.random()}`;
    const channelName = `reset-${Math.random()}`;
    const makeTab = (delay: number) => {
      const bridge = createBroadcastCrossTab<State>({ channelName })!;
      const source = createMockSource<State>({ filters: [] });
      const backend = createStorage<State>(
        () => idbStateStorage([db, "entries"]),
        jsonCodec(),
      )!;
      const eventTarget = delay
        ? delayRemovals(bridge.crossTabEventTarget, delay)
        : bridge.crossTabEventTarget;
      const saved = persistSource(source, {
        name: "filters",
        storage: bridge.wrap(backend),
        crossTab: true,
        crossTabEventTarget: eventTarget,
        skipPersist: ({ filters }) => filters.length === 0,
        ...(options.withRemove !== false && {
          onCrossTabRemove: () => source.setState(() => ({ filters: [] })),
        }),
      });
      return { bridge, source, saved };
    };
    const tabA = makeTab(0);
    const tabB = makeTab(options.delayRemovalMs ?? 0);
    await tabA.saved.flush();
    await tabB.saved.flush();
    await waitForHydration(tabA.saved.hasHydrated);
    await waitForHydration(tabB.saved.hasHydrated);
    const savedEntry = async (): Promise<StorageValue<State> | null> => {
      const storage = createStorage<State>(
        () => idbStateStorage([db, "entries"]),
        jsonCodec(),
      )!;
      return (await storage.getItem("filters")) as StorageValue<State> | null;
    };
    const close = () => {
      tabA.saved.destroy();
      tabB.saved.destroy();
      tabA.bridge.close();
      tabB.bridge.close();
    };
    return { tabA, tabB, savedEntry, close };
  };
  it("keeps the new filters when one tab resets and sets new ones at once", async () => {
    for (let round = 0; round < 3; round++) {
      const { tabA, tabB, savedEntry, close } = await open({});
      tabA.source.setState(() => ({ filters: ["old"] }));
      await settle();
      expect(tabB.source.state).toEqual({ filters: ["old"] });

      tabA.source.setState(() => ({ filters: [] }));
      tabA.source.setState(() => ({ filters: ["new"] }));
      await settle();

      expect((await savedEntry())?.state).toEqual({ filters: ["new"] });
      expect(tabA.source.state).toEqual({ filters: ["new"] });
      expect(tabB.source.state).toEqual({ filters: ["new"] });
      close();
    }
  });

  it("keeps the new filters when the other tab is busy and hears the reset late", async () => {
    const { tabA, tabB, savedEntry, close } = await open({
      delayRemovalMs: 150,
    });
    tabA.source.setState(() => ({ filters: ["old"] }));
    await settle();
    expect(tabB.source.state).toEqual({ filters: ["old"] });

    tabA.source.setState(() => ({ filters: [] }));
    await wait(100);
    tabA.source.setState(() => ({ filters: ["new"] }));
    await wait(250);

    expect((await savedEntry())?.state).toEqual({ filters: ["new"] });
    expect(tabB.source.state).toEqual({ filters: ["new"] });
    close();
  });

  it("keeps the new filters when the reset comes 100 ms before them", async () => {
    const { tabA, tabB, savedEntry, close } = await open({});
    tabA.source.setState(() => ({ filters: ["old"] }));
    await settle();

    tabA.source.setState(() => ({ filters: [] }));
    await wait(100);
    tabA.source.setState(() => ({ filters: ["new"] }));
    await settle();

    expect((await savedEntry())?.state).toEqual({ filters: ["new"] });
    expect(tabB.source.state).toEqual({ filters: ["new"] });
    close();
  });

  it("keeps the new filters without `onCrossTabRemove`", async () => {
    const { tabA, savedEntry, close } = await open({
      withRemove: false,
    });
    tabA.source.setState(() => ({ filters: ["old"] }));
    await settle();

    tabA.source.setState(() => ({ filters: [] }));
    await wait(100);
    tabA.source.setState(() => ({ filters: ["new"] }));
    await settle();

    expect((await savedEntry())?.state).toEqual({ filters: ["new"] });
    expect(tabA.source.state).toEqual({ filters: ["new"] });
    close();
  });

  it("saves or removes a change a person makes after the reset, as always", async () => {
    const { tabA, tabB, savedEntry, close } = await open({});
    tabA.source.setState(() => ({ filters: ["old"] }));
    await settle();
    expect(tabB.source.state).toEqual({ filters: ["old"] });

    tabA.source.setState(() => ({ filters: [] }));
    await settle();
    expect(tabB.source.state).toEqual({ filters: [] });
    expect(await savedEntry()).toBeNull();

    tabB.source.setState(() => ({ filters: ["mine"] }));
    await wait(30);
    expect((await savedEntry())?.state).toEqual({ filters: ["mine"] });

    tabB.source.setState(() => ({ filters: [] }));
    await wait(30);
    expect(await savedEntry()).toBeNull();
    close();
  });

  it("writes nothing and removes nothing inside `onCrossTabRemove`", async () => {
    const db = `reset-quiet-${Math.random()}`;
    const channelName = `reset-quiet-${Math.random()}`;
    const backend = () => idbStateStorage([db, "entries"]);
    const makeTab = () => {
      const bridge = createBroadcastCrossTab<State>({ channelName })!;
      const source = createMockSource<State>({ filters: [] });
      const storage = createStorage<State>(backend, jsonCodec())!;
      const calls = { set: 0, remove: 0 };
      const counting: PersistStorage<State> = {
        ...storage,
        getItem: (name) => storage.getItem(name),
        setItem: (name, value) => {
          calls.set++;
          return storage.setItem(name, value);
        },
        removeItem: (name) => {
          calls.remove++;
          return storage.removeItem(name);
        },
      };
      const saved = persistSource(source, {
        name: "filters",
        storage: bridge.wrap(counting),
        crossTab: true,
        crossTabEventTarget: bridge.crossTabEventTarget,
        skipPersist: ({ filters }) => filters.length === 0,
        onCrossTabRemove: () => source.setState(() => ({ filters: [] })),
      });
      return { bridge, source, saved, calls };
    };
    const tabA = makeTab();
    const tabB = makeTab();
    await tabA.saved.flush();
    await tabB.saved.flush();
    await waitForHydration(tabA.saved.hasHydrated);
    await waitForHydration(tabB.saved.hasHydrated);
    tabA.source.setState(() => ({ filters: ["old"] }));
    await settle();
    expect(tabB.source.state).toEqual({ filters: ["old"] });

    tabB.calls.set = 0;
    tabB.calls.remove = 0;
    // Another tab clears the entry. Tab B resets its store inside the callback.
    await tabA.saved.clearStorage();
    await settle();

    expect(tabB.source.state).toEqual({ filters: [] });
    expect(tabB.calls).toEqual({ set: 0, remove: 0 });
    const storage = createStorage<State>(backend, jsonCodec())!;
    expect(await storage.getItem("filters")).toBeNull();

    // A change by a person afterwards is saved and removed as always.
    tabB.source.setState(() => ({ filters: ["mine"] }));
    await wait(30);
    expect(tabB.calls.set).toBe(1);
    expect((await storage.getItem("filters"))?.state).toEqual({
      filters: ["mine"],
    });
    tabB.source.setState(() => ({ filters: [] }));
    await wait(30);
    expect(tabB.calls.remove).toBe(1);
    expect(await storage.getItem("filters")).toBeNull();

    tabA.saved.destroy();
    tabB.saved.destroy();
    tabA.bridge.close();
    tabB.bridge.close();
  });

  it("keeps new filters with separate localStorage tabs and with one opened by the other", async () => {
    for (const openedByOther of [false, true]) {
      const memory = new MemoryStorage();
      const pageA = new EventTarget();
      const pageB = new EventTarget();
      interface Other {
        page: EventTarget;
        backend?: StateStorage;
      }
      const storageFor = (others: Other[], opened: boolean): StateStorage => {
        const self: StateStorage = {
          getItem: (name) => memory.getItem(name),
          setItem: (name, value) => {
            memory.setItem(name, value);
            for (const other of others) {
              // Opened windows get the event in the same moment, separate tabs after it.
              const send = () =>
                other.page.dispatchEvent(
                  Object.assign(new Event("storage"), {
                    key: name,
                    newValue: value,
                    storageArea: other.backend,
                  } as CrossTabStorageEvent),
                );
              if (opened) send();
              else setTimeout(send, 0);
            }
          },
          removeItem: (name) => {
            memory.removeItem(name);
            for (const other of others) {
              const send = () =>
                other.page.dispatchEvent(
                  Object.assign(new Event("storage"), {
                    key: name,
                    newValue: null,
                    storageArea: other.backend,
                  } as CrossTabStorageEvent),
                );
              if (opened) send();
              else setTimeout(send, 0);
            }
          },
        };
        return self;
      };
      const otherA: Other = { page: pageA };
      const otherB: Other = { page: pageB };
      const rawA = storageFor([otherB], openedByOther);
      const rawB = storageFor([otherA], openedByOther);
      otherA.backend = rawA;
      otherB.backend = rawB;
      const makeTab = (own: EventTarget, backend: StateStorage) => {
        const source = createMockSource<State>({ filters: [] });
        const saved = persistSource(source, {
          name: "filters",
          storage: createStorage<State>(() => backend, jsonCodec())!,
          crossTab: true,
          crossTabEventTarget: own as unknown as CrossTabEventTarget,
          skipPersist: ({ filters }) => filters.length === 0,
          onCrossTabRemove: () => source.setState(() => ({ filters: [] })),
        });
        return { source, saved };
      };
      const tabA = makeTab(pageA, rawA);
      const tabB = makeTab(pageB, rawB);
      await tabA.saved.flush();
      await tabB.saved.flush();
      await waitForHydration(tabA.saved.hasHydrated);
      await waitForHydration(tabB.saved.hasHydrated);
      tabA.source.setState(() => ({ filters: ["old"] }));
      await wait(30);
      expect(tabB.source.state).toEqual({ filters: ["old"] });

      tabA.source.setState(() => ({ filters: [] }));
      tabA.source.setState(() => ({ filters: ["new"] }));
      await wait(80);

      expect(memory.getItem("filters")).toContain('"new"');
      expect(tabB.source.state).toEqual({ filters: ["new"] });
      tabA.saved.destroy();
      tabB.saved.destroy();
    }
  });
});
