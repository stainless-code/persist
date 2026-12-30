import { afterEach, beforeEach, describe, expect, it, spyOn } from "bun:test";

import { createStore } from "zustand/vanilla";

import { serovalCodec } from "../adapters/codecs/seroval";
import {
  createStandardSchemaStorage,
  createStandardSchemaStorageAsync,
  withStandardSchema,
} from "../adapters/codecs/standard-schema";
import type { StandardSchemaV1 } from "../adapters/codecs/standard-schema";
import { persistStore } from "../adapters/sources/zustand";
import { createBroadcastCrossTab } from "../adapters/transport/crosstab";
import { createMockSource } from "../testing/mock-source";
import { until } from "../testing/until";
import { persistFormSource } from "./form";
import { toHydrationSignal } from "./hydration";
import {
  createJSONStorage,
  createStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type { PersistApi, PersistOptions, StateStorage } from "./persist-core";

interface State {
  n: number;
}
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

/** A disk that answers at once, or later. */
const createDisk = (isSlow: boolean, text?: string) => {
  const items = new Map(text === undefined ? [] : [["app", text]]);
  const broken = { read: false, write: false };
  const answer = <T>(work: () => T): any =>
    isSlow ? wait(1).then(work) : work();
  const call = (what: keyof typeof broken) => {
    if (broken[what]) throw new Error(`no ${what}`);
  };
  const disk: StateStorage = {
    getItem: (name) => answer(() => (call("read"), items.get(name) ?? null)),
    setItem: (name, value) =>
      answer(() => (call("write"), void items.set(name, value))),
    removeItem: (name) => answer(() => void items.delete(name)),
  };
  return { disk, items, broken };
};

const schema: StandardSchemaV1<unknown, State> = {
  "~standard": {
    version: 1,
    vendor: "test",
    validate: (value) =>
      typeof (value as State)?.n === "number"
        ? { value: value as State }
        : { issues: [{ message: "n is no number" }] },
  },
};
const HALF = '{"state":{"n":';
const WRONG = '{"state":{"n":"five"},"version":0}';

describe("an entry that can’t be used", () => {
  const storages: [
    string,
    string,
    (disk: StateStorage) => PersistOptions<State>["storage"],
  ][] = [
    ["half a JSON text", HALF, (disk) => createJSONStorage(() => disk)],
    [
      "half a text of seroval",
      HALF,
      (disk) => createStorage(() => disk, serovalCodec()),
    ],
    [
      "one that a schema rejects",
      WRONG,
      (disk) => createStandardSchemaStorage(() => disk, schema),
    ],
    [
      "one that an async schema rejects",
      WRONG,
      (disk) => createStandardSchemaStorageAsync(() => disk, schema),
    ],
    [
      "one that a schema around another rejects",
      WRONG,
      (disk) =>
        withStandardSchema(createJSONStorage<State>(() => disk)!, schema),
    ],
    [
      "half a text below a schema",
      HALF,
      (disk) => createStandardSchemaStorage(() => disk, schema),
    ],
    [
      "half a text with the channel",
      HALF,
      (disk) => {
        const tabs = createBroadcastCrossTab<State>({ channelName: "broken" })!;
        ends.push(tabs.close);
        return tabs.wrap(createJSONStorage<State>(() => disk)!);
      },
    ],
  ];
  for (const isSlow of [false, true])
    for (const [what, text, make] of storages)
      it(`is told once: ${what}${isSlow ? ", from a slow storage" : ""}`, async () => {
        const { disk, items } = createDisk(isSlow, text);
        const heard: [unknown, string][] = [];
        const source = createMockSource<State>({ n: 0 });
        const saved = persistSource(source, {
          name: "app",
          storage: make(disk),
          onError: (error, { phase }) => heard.push([error, phase]),
        });
        ends.push(saved.destroy);
        await wait(10);
        expect(saved.hasHydrated()).toBe(true);
        expect(source.getState()).toEqual({ n: 0 });
        expect(items.get("app")).toBe(text);
        expect(heard).toHaveLength(1);
        expect(heard[0]![0]).toBeInstanceOf(Error);
        expect(heard[0]![1]).toBe("hydrate");
        source.setState(() => ({ n: 1 }));
        expect(await saved.flush()).toBe(true);
        expect(heard).toHaveLength(1);
      });

  it("is removed with `clearCorruptOnFailure`, and told", async () => {
    const { disk, items } = createDisk(false, HALF);
    const heard: string[] = [];
    persistSource(createMockSource<State>({ n: 0 }), {
      name: "app",
      storage: createStorage(() => disk, jsonCodec<State>(), {
        clearCorruptOnFailure: true,
      }),
      onError: (_, { phase }) => heard.push(phase),
    });
    await wait();
    expect(items.size).toBe(0);
    expect(heard).toEqual(["hydrate"]);
  });

  it("isn’t told by a look, only by a load", async () => {
    const { disk } = createDisk(false, HALF);
    const storage = createStandardSchemaStorage(() => disk, schema)!;
    expect(storage.getItem("app")).toBeNull();
    expect(() => storage.peek!("app")).not.toThrow();
  });

  it("isn’t told for a load that is over", async () => {
    const { disk } = createDisk(true, HALF);
    const heard: string[] = [];
    const saved = persistSource(createMockSource<State>({ n: 0 }), {
      name: "app",
      storage: createJSONStorage<State>(() => disk),
      onError: (_, { phase }) => heard.push(phase),
    });
    void saved.rehydrate();
    await wait(10);
    expect(heard).toEqual(["hydrate"]);
    void saved.rehydrate();
    saved.destroy();
    await wait(10);
    expect(heard).toEqual(["hydrate"]);
  });
});

/** Takes what would be an uncaught error. */
const catchUncaught = () => {
  const caught: unknown[] = [];
  const real = globalThis.setTimeout;
  const spy = spyOn(globalThis, "setTimeout").mockImplementation(((
    work: () => void,
    ms?: number,
  ) =>
    real(() => {
      try {
        work();
      } catch (error) {
        caught.push(error);
      }
    }, ms)) as never);
  ends.push(() => spy.mockRestore());
  return caught;
};

describe("an `onError` that throws", () => {
  const own = new Error("from onError");
  const onError = () => {
    throw own;
  };

  for (const isSlow of [false, true]) {
    const where = isSlow ? "a slow storage" : "a storage that answers at once";

    it(`never reaches the change of the store, with ${where}`, async () => {
      const caught = catchUncaught();
      const { disk, broken, items } = createDisk(isSlow);
      const store = createStore<State>(() => ({ n: 0 }));
      const saved = persistStore(store, {
        name: "app",
        storage: createJSONStorage<State>(() => disk),
        onError,
      });
      ends.push(saved.destroy);
      await saved.flush();
      broken.write = true;
      expect(() => store.setState({ n: 1 })).not.toThrow();
      expect(await saved.flush()).toBe(false);
      expect(saved.getSaveStatus()).toBe("failed");
      await wait();
      expect(caught).toEqual([own]);
      broken.write = false;
      store.setState({ n: 2 });
      expect(await saved.flush()).toBe(true);
      expect(items.get("app")).toContain('"n":2');
    });

    it(`doesn’t keep the store loading, with ${where}`, async () => {
      const caught = catchUncaught();
      const { disk, broken } = createDisk(isSlow);
      broken.read = true;
      const saved = persistSource(createMockSource<State>({ n: 0 }), {
        name: "app",
        storage: createJSONStorage<State>(() => disk),
        onError,
      });
      ends.push(saved.destroy);
      await until(() => caught.length > 0);
      expect(saved.hasHydrated()).toBe(true);
      expect(caught).toEqual([own]);
    });
  }

  it("doesn’t stop an app that has no storage", async () => {
    const caught = catchUncaught();
    expect(() =>
      persistSource(createMockSource<State>({ n: 0 }), {
        name: "app",
        onError,
      }),
    ).not.toThrow();
    await wait();
    expect(caught).toEqual([own]);
  });
});

describe("everybody who waits for the end of loading", () => {
  const world = globalThis as { window?: unknown };
  const before = world.window;
  beforeEach(() => {
    // A server has none.
    world.window = new EventTarget();
  });
  afterEach(() => {
    world.window = before;
  });

  const blocked: StateStorage = {
    getItem() {
      throw new DOMException("denied", "SecurityError");
    },
    setItem() {},
    removeItem() {},
  };
  const rejecting: StateStorage = {
    ...blocked,
    getItem: () => Promise.reject(new Error("later")),
  };
  const rows: [string, StateStorage | undefined][] = [
    ["works", createDisk(false).disk],
    ["rejects later", rejecting],
    ["throws at once", blocked],
    ["isn’t available", undefined],
  ];
  type Open = (
    storage: PersistOptions<any>["storage"],
    name: string,
  ) => PersistApi<any>;
  const options = (storage: PersistOptions<any>["storage"], name: string) => ({
    name,
    onError() {},
    ...(storage && { storage }),
  });
  const sources: Record<string, Open> = {
    persistSource: (storage, name) =>
      persistSource(createMockSource<State>({ n: 0 }), options(storage, name)),
    persistStore: (storage, name) =>
      persistStore(
        createStore<State>(() => ({ n: 0 })),
        options(storage, name),
      ),
    persistForm: (storage, name) =>
      persistFormSource<State, "n">(
        {
          tellsAfterReset: false,
          read: () => ({
            values: { n: 0 },
            defaults: { n: 0 },
            isSubmitting: false,
            sent: 0,
            isNew: true,
          }),
          write() {},
          subscribe: () => () => {},
        },
        { ...options(storage, name), fields: ["n"] },
      ),
  };

  for (const [kind, open] of Object.entries(sources))
    for (const [what, disk] of rows)
      it(`is told once by ${kind} when the storage ${what}`, async () => {
        const saved = open(disk && createJSONStorage(() => disk), "app");
        ends.push(saved.destroy);
        expect(saved.hasHydrated()).toBe(false);
        const isShown: boolean[] = [saved.hasHydrated()];
        const signal = toHydrationSignal(saved)!;
        signal.subscribeHydrated(() => isShown.push(signal.isHydrated()));
        let times = 0;
        saved.onFinishHydration(() => {
          times++;
          expect(saved.hasHydrated()).toBe(true);
        });
        const stop = saved.onFinishHydration(() => (times += 10));
        stop();
        expect(times).toBe(0);
        await wait(10);
        expect(times).toBe(1);
        expect(saved.hasHydrated()).toBe(true);
        // Once it was shown, it stays.
        expect(isShown.slice(isShown.indexOf(true))).not.toContain(false);
        // Someone who asks long after that has missed it, as always.
        saved.onFinishHydration(() => times++);
        await wait();
        expect(times).toBe(1);
      });

  for (const [what, disk] of rows) {
    /** Two usual ways to start an app when its state is in. */
    const ways: Record<
      string,
      (saved: PersistApi<any>, go: () => void) => void
    > = {
      "listens, then asks": (saved, go) => {
        saved.onFinishHydration(go);
        if (saved.hasHydrated()) go();
      },
      "asks, or else listens": (saved, go) => {
        if (saved.hasHydrated()) go();
        else saved.onFinishHydration(go);
      },
      "listens, and loads twice more": (saved, go) => {
        saved.onFinishHydration(go);
        void saved.rehydrate();
        void saved.rehydrate();
      },
    };
    for (const [way, use] of Object.entries(ways))
      it(`starts an app once that ${way}, when the storage ${what}`, async () => {
        const open = sources.persistSource!;
        const saved = open(disk && createJSONStorage(() => disk), "app");
        ends.push(saved.destroy);
        let starts = 0;
        use(saved, () => starts++);
        await wait(10);
        expect(starts).toBe(1);
        // Each later load is a new one, and is told as well.
        let begins = 0;
        saved.onHydrate(() => begins++);
        const loaded = saved.rehydrate();
        // The app is running, so its page stays.
        expect(saved.hasHydrated()).toBe(true);
        await loaded;
        expect([begins, saved.hasHydrated()]).toEqual([1, true]);
      });

    it(`tells nobody after destroy() when the storage ${what}`, async () => {
      const open = sources.persistSource!;
      const saved = open(disk && createJSONStorage(() => disk), "app");
      let times = 0;
      saved.onFinishHydration(() => times++);
      saved.destroy();
      await wait(10);
      expect(times).toBe(0);
    });
  }

  it("waits for `rehydrate` with `skipHydration`, also without a storage", async () => {
    for (const storage of [
      undefined,
      createJSONStorage<State>(() => blocked),
    ]) {
      let times = 0;
      const saved = persistSource(createMockSource<State>({ n: 0 }), {
        ...options(storage, "app"),
        skipHydration: true,
      });
      saved.onFinishHydration(() => times++);
      await wait();
      expect([times, saved.hasHydrated()]).toEqual([0, false]);
      await saved.rehydrate();
      expect([times, saved.hasHydrated()]).toEqual([1, true]);
    }
  });

  // Nor has a worker: no `localStorage`, and no `window` either.
  it("has nothing to wait for on a server, which has no storage", async () => {
    world.window = undefined;
    let times = 0;
    const saved = persistSource(
      createMockSource<State>({ n: 0 }),
      options(undefined, "app"),
    );
    saved.onFinishHydration(() => times++);
    expect(saved.hasHydrated()).toBe(true);
    await saved.rehydrate();
    await wait();
    expect([times, saved.hasHydrated()]).toEqual([0, true]);
  });

  it("is told although another listener throws", async () => {
    const heard: string[] = [];
    const saved = persistSource(createMockSource<State>({ n: 0 }), {
      name: "app",
      onError: (_, { phase }) => heard.push(phase),
    });
    let times = 0;
    saved.onFinishHydration(() => {
      throw new Error("mine");
    });
    saved.onFinishHydration(() => times++);
    await wait();
    expect(heard).toEqual(["hydrate", "hydrate"]);
    expect(times).toBe(1);
  });
});
