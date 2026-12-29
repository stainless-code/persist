import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  spyOn,
} from "bun:test";

import {
  IDBDatabase as FakeDatabase,
  IDBFactory as FakeFactory,
  IDBObjectStore as FakeObjectStore,
} from "fake-indexeddb";
import { clear, createStore, get } from "idb-keyval";

import { createStorage, persistSource } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";
import { serovalCodec } from "../codecs/seroval";
import { createIdbStorage, idbStateStorage } from "./idb";

// bun has no IndexedDB. The real idb-keyval runs on an in-memory one here, so
// that a connection can be lost as it is in a browser.
const connections: IDBDatabase[] = [];

/** Close every connection without a `close` event, as a browser may do it. */
function loseConnections(): void {
  for (const db of connections.splice(0)) db.close();
}

const originalIndexedDB = Object.getOwnPropertyDescriptor(
  globalThis,
  "indexedDB",
);

beforeAll(() => {
  const factory = new FakeFactory();
  const open = factory.open.bind(factory);
  factory.open = (...args) => {
    const request = open(...args);
    request.addEventListener("success", () => {
      connections.push(request.result as unknown as IDBDatabase);
    });
    return request;
  };
  Object.defineProperty(globalThis, "indexedDB", {
    configurable: true,
    writable: true,
    value: factory,
  });
});

afterAll(() => {
  if (originalIndexedDB) {
    Object.defineProperty(globalThis, "indexedDB", originalIndexedDB);
  } else {
    Reflect.deleteProperty(globalThis, "indexedDB");
  }
});

/** IndexedDB answers in tasks, not in microtasks. */
async function waitForHydration(hasHydrated: () => boolean): Promise<void> {
  for (let tries = 0; !hasHydrated(); tries++) {
    if (tries > 200) throw new Error("waitForHydration: never hydrated");
    await new Promise((resolve) => setTimeout(resolve, 1));
  }
}

let databases = 0;
/** A database that no other test uses. */
const newDatabase = () => `db-${++databases}`;

describe("createIdbStorage", () => {
  beforeEach(() => clear(createStore("keyval-store", "keyval")));

  it("idbStateStorage maps idb-keyval's undefined-for-missing to null", async () => {
    const storage = idbStateStorage();
    expect(await storage.getItem("missing")).toBeNull();

    await storage.setItem("k", "v");
    expect(await storage.getItem("k")).toBe("v");

    await storage.removeItem("k");
    expect(await storage.getItem("k")).toBeNull();
  });

  it("createIdbStorage round-trips through the persist pipeline (structured mode)", async () => {
    const storage = createIdbStorage<{ count: number }>()!;

    const source = createMockSource({ count: 0 });
    const persist = persistSource(source, { name: "idb-json", storage });
    await waitForHydration(persist.hasHydrated);

    source.setState(() => ({ count: 7 }));
    await persist.flush();
    expect((await storage.getItem("idb-json"))?.state.count).toBe(7);

    // Fresh source hydrates from the async backend.
    const source2 = createMockSource({ count: 0 });
    const persist2 = persistSource(source2, {
      name: "idb-json",
      storage,
      skipHydration: true,
    });
    await persist2.rehydrate();
    expect(source2.state.count).toBe(7);

    persist.destroy();
    persist2.destroy();
  });

  it("stores the envelope natively — Set survives with NO codec (raw object in storage)", async () => {
    const storage = createIdbStorage<{ tags: Set<string> }>()!;

    const source = createMockSource({ tags: new Set<string>() });
    const persist = persistSource(source, { name: "idb-structured", storage });
    await waitForHydration(persist.hasHydrated);

    source.setState(() => ({ tags: new Set(["a", "b"]) }));
    await persist.flush();

    // The backend holds the raw envelope object — not a serialized string.
    const rawStored = (await get(
      "idb-structured",
      createStore("keyval-store", "keyval"),
    )) as {
      state: { tags: Set<string> };
    };
    expect(typeof rawStored).toBe("object");
    expect(rawStored.state.tags instanceof Set).toBe(true);

    // Fresh source hydrates the Set back without any codec.
    const source2 = createMockSource({ tags: new Set<string>() });
    const persist2 = persistSource(source2, {
      name: "idb-structured",
      storage,
      skipHydration: true,
    });
    await persist2.rehydrate();
    expect(source2.state.tags).toEqual(new Set(["a", "b"]));

    persist.destroy();
    persist2.destroy();
  });

  it("codec escape hatch: string codecs compose over idbStateStorage via createStorage (encryption/compression/legacy recipe)", async () => {
    const storage = createStorage<{ tags: Set<string> }>(
      () => idbStateStorage(),
      serovalCodec(),
    )!;
    await storage.setItem("idb-seroval", {
      state: { tags: new Set(["a"]) },
      version: 0,
    });
    const stored = await storage.getItem("idb-seroval");
    expect(stored?.state.tags instanceof Set).toBe(true);
  });

  it("forwards a custom idb-keyval store so keys are namespaced away from the default", async () => {
    const customStore = createStore(newDatabase(), "state");
    const storage = createIdbStorage<{ count: number }>({
      store: customStore,
    })!;

    await storage.setItem("shared-key", { state: { count: 1 }, version: 0 });
    expect((await storage.getItem("shared-key"))?.state.count).toBe(1);
    // The default store never saw the key.
    expect(await idbStateStorage().getItem("shared-key")).toBeNull();
  });

  itImportsOnlyFromCore(new URL("./idb.ts", import.meta.url));
});

describe.each(["the default store", "a custom store"])(
  "a lost connection, with %s",
  (kind) => {
    let database: string;
    let store: ReturnType<typeof createStore> | undefined;
    let opened: ReturnType<typeof spyOn<IDBFactory, "open">>;

    /** What is really there, read with a connection of its own. */
    const saved = (name: string) =>
      get(
        name,
        createStore(database, kind === "a custom store" ? "s" : "keyval"),
      );

    beforeEach(() => {
      database = kind === "a custom store" ? newDatabase() : "keyval-store";
      store =
        kind === "a custom store" ? createStore(database, "s") : undefined;
      opened = spyOn(indexedDB, "open");
    });

    /** A storage that is connected, as after the first load. */
    async function connected() {
      const storage = idbStateStorage(store);
      await storage.setItem("k", "before");
      opened.mockClear();
      return storage;
    }

    afterEach(() => {
      opened.mockRestore();
    });

    it("passes on a full storage unchanged, and tries once", async () => {
      const storage = await connected();
      const full = new DOMException("full", "QuotaExceededError");
      const put = spyOn(FakeObjectStore.prototype, "put").mockImplementation(
        () => {
          throw full;
        },
      );
      try {
        const saving = storage.setItem("k", "after");
        expect(await Promise.resolve(saving).catch((error) => error)).toBe(
          full,
        );
        expect(put).toHaveBeenCalledTimes(1);
        expect(opened).not.toHaveBeenCalled();
      } finally {
        put.mockRestore();
      }
    });

    it("does not repeat a save that had started", async () => {
      const storage = await connected();
      const lost = new DOMException("lost", "InvalidStateError");
      const put = spyOn(FakeObjectStore.prototype, "put").mockImplementation(
        () => {
          throw lost;
        },
      );
      try {
        const saving = storage.setItem("k", "after");
        expect(await Promise.resolve(saving).catch((error) => error)).toBe(
          lost,
        );
        expect(put).toHaveBeenCalledTimes(1);
      } finally {
        put.mockRestore();
      }
    });

    it("loads", async () => {
      const storage = await connected();
      loseConnections();
      expect(await storage.getItem("k")).toBe("before");
    });

    it("saves", async () => {
      const storage = await connected();
      loseConnections();
      await storage.setItem("k", "after");
      expect(await saved("k")).toBe("after");
    });

    it("removes", async () => {
      const storage = await connected();
      loseConnections();
      await storage.removeItem("k");
      expect(await saved("k")).toBeUndefined();
    });

    it("saves again after every loss, not only the first", async () => {
      const storage = await connected();
      for (const value of ["one", "two", "three"]) {
        loseConnections();
        await storage.setItem("k", value);
        expect(await saved("k")).toBe(value);
      }
    });

    it("keeps what someone typed, and onError hears nothing", async () => {
      await connected();
      const errors: unknown[] = [];
      const options = {
        name: "typed",
        storage: createIdbStorage<{ text: string }>({ store }),
        onError: (error: unknown) => errors.push(error),
      };
      const source = createMockSource({ text: "" });
      const persist = persistSource(source, options);
      await waitForHydration(persist.hasHydrated);

      loseConnections();
      source.setState(() => ({ text: "a" }));
      source.setState(() => ({ text: "ab" }));
      expect(await persist.flush()).toBe(true);

      const reloaded = createMockSource({ text: "" });
      const persist2 = persistSource(reloaded, {
        ...options,
        skipHydration: true,
      });
      loseConnections();
      await persist2.rehydrate();
      expect(reloaded.state.text).toBe("ab");
      expect(errors).toEqual([]);

      persist.destroy();
      persist2.destroy();
    });

    it("opens one new connection for many saves, also from several stores", async () => {
      const one = await connected();
      loseConnections();
      const two = idbStateStorage(store);
      await Promise.all([
        ...Array.from({ length: 10 }, (_, i) => one.setItem(`a${i}`, "x")),
        ...Array.from({ length: 10 }, (_, i) => two.setItem(`b${i}`, "x")),
      ]);
      expect(opened).toHaveBeenCalledTimes(1);
    });

    it("never lets an older save land after a newer one", async () => {
      const storage = await connected();
      const steps = async (count: number) => {
        for (let i = 0; i < count; i++) await Promise.resolve();
      };
      // Each save comes at every possible step of opening it again.
      for (let first = 0; first < 12; first++) {
        for (let second = 0; second < 12; second++) {
          loseConnections();
          const saves = [storage.setItem("k", "1")];
          await steps(first);
          saves.push(storage.setItem("k", "2"));
          await steps(second);
          const newest = `newest ${first} ${second}`;
          saves.push(storage.setItem("k", newest));
          await Promise.all(saves);
          expect(await saved("k")).toBe(newest);
        }
      }
    });

    it("tries once when IndexedDB is gone, and works when it is back", async () => {
      const storage = await connected();
      const gone = new DOMException(
        "Connection to Indexed Database server lost",
        "UnknownError",
      );
      loseConnections();
      opened.mockImplementation(() => {
        throw gone;
      });
      expect(
        await Promise.resolve(storage.setItem("k", "x")).catch((e) => e),
      ).toBe(gone);
      expect(opened).toHaveBeenCalledTimes(1);

      opened.mockRestore();
      await storage.setItem("k", "back");
      expect(await saved("k")).toBe("back");
    });

    it("opens again when starting fails with Safari's UnknownError", async () => {
      const storage = await connected();
      const transaction = spyOn(
        FakeDatabase.prototype,
        "transaction",
      ).mockImplementationOnce(() => {
        throw new DOMException(
          "Connection to Indexed Database server lost",
          "UnknownError",
        );
      });
      try {
        await storage.setItem("k", "after");
      } finally {
        transaction.mockRestore();
      }
      expect(await saved("k")).toBe("after");
    });
  },
);

describe("a connection that Persist can't open again", () => {
  it("reports a save that was under way, and the next change saves everything", async () => {
    const database = newDatabase();
    const store = createStore(database, "s");
    const errors: unknown[] = [];
    const source = createMockSource({ text: "" });
    const persist = persistSource(source, {
      name: "k",
      storage: createIdbStorage<{ text: string }>({ store }),
      onError: (error) => errors.push(error),
    });
    await waitForHydration(persist.hasHydrated);

    const put = spyOn(FakeObjectStore.prototype, "put").mockImplementationOnce(
      function (this: IDBObjectStore) {
        loseConnections();
        this.transaction.abort();
        return undefined as never;
      },
    );
    source.setState(() => ({ text: "a" }));
    expect(await persist.flush()).toBe(false);
    put.mockRestore();
    expect(errors).toHaveLength(1);

    source.setState(() => ({ text: "ab" }));
    expect(await persist.flush()).toBe(true);
    expect(await get("k", createStore(database, "s"))).toMatchObject({
      state: { text: "ab" },
    });
    expect(errors).toHaveLength(1);
    persist.destroy();
  });

  it("reports a missing object store, and doesn't open it every time", async () => {
    const database = newDatabase();
    const storage = idbStateStorage(createStore(database, "gone"));
    await storage.setItem("k", "v");
    // Someone replaces the database with one that has other object stores.
    loseConnections();
    indexedDB.deleteDatabase(database);
    await createStore(database, "other")("readonly", () => null);

    const load = () => Promise.resolve(storage.getItem("k")).catch((e) => e);
    expect((await load()).name).toBe("NotFoundError");
    const opened = spyOn(indexedDB, "open");
    expect((await load()).name).toBe("NotFoundError");
    expect(opened).not.toHaveBeenCalled();
    opened.mockRestore();
  });

  it("reports a custom store that was lost before its first use here", async () => {
    const store = createStore(newDatabase(), "s");
    await store("readonly", () => null);
    loseConnections();
    const error = await Promise.resolve(
      idbStateStorage(store).getItem("k"),
    ).catch((e) => e);
    expect(error.name).toBe("InvalidStateError");
  });
});

it("reports what a hand-written store throws at once", async () => {
  const thrown = new Error("thrown");
  const store = (_mode: IDBTransactionMode, callback: (store: never) => void) =>
    callback({ name: "s", transaction: { db: { name: "d" } } } as never);
  const put = () => {
    throw thrown;
  };
  const saving = idbStateStorage(((
    mode: IDBTransactionMode,
    callback: (store: never) => void,
  ) =>
    store(mode, (objectStore: object) =>
      callback({ ...objectStore, put } as never),
    )) as never).setItem("k", "v");
  expect(await Promise.resolve(saving).catch((error) => error)).toBe(thrown);
});

it("creates a storage without touching IndexedDB, for a server", async () => {
  const fake = globalThis.indexedDB;
  Reflect.deleteProperty(globalThis, "indexedDB");
  try {
    expect(createIdbStorage()).toBeDefined();
  } finally {
    globalThis.indexedDB = fake;
  }
});
