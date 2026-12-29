import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  mock,
  spyOn,
} from "bun:test";

import {
  IDBDatabase as FakeDatabase,
  IDBFactory as FakeFactory,
  IDBObjectStore as FakeObjectStore,
} from "fake-indexeddb";
import * as idbKeyval from "idb-keyval";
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

type IdbKeyval = Pick<typeof idbKeyval, "get" | "set" | "del">;
const realIdbKeyval = { ...idbKeyval };
let copies = 0;

/** idb-keyval as after a page load: its default store isn't opened yet. */
async function freshIdbKeyval(): Promise<typeof idbKeyval> {
  return import(
    `${Bun.resolveSync("idb-keyval", import.meta.dir)}?${++copies}`
  );
}

/** Persist as after a page load, with that idb-keyval. */
async function pageLoad(
  kv?: IdbKeyval,
): Promise<typeof import("./idb") & { kv: IdbKeyval }> {
  kv ??= await freshIdbKeyval();
  mock.module("idb-keyval", () => ({ ...realIdbKeyval, ...kv }));
  return { ...(await import(`./idb.ts?${++copies}`)), kv };
}

/** What a call ends in: its value, its error, or "hangs". */
async function outcome(call: () => unknown): Promise<unknown> {
  const hangs = new Promise((resolve) => setTimeout(resolve, 100, "hangs"));
  try {
    return await Promise.race([call(), hangs]);
  } catch (error) {
    return error;
  }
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
  mock.module("idb-keyval", () => realIdbKeyval);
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

describe("a function as `store` is the app's own", () => {
  /** Encrypts and adds a prefix, and can be locked. */
  function vault(database: string) {
    const plain = createStore(database, "s");
    const state = { locked: false, calls: 0 };
    const store: idbKeyval.UseStore = async (mode, callback) => {
      state.calls++;
      if (state.locked) throw new Error("Vault is locked");
      return plain(mode, (objectStore) =>
        callback({
          transaction: objectStore.transaction,
          name: objectStore.name,
          put: (value: string, key: string) =>
            objectStore.put(`encrypted ${value.length}`, `tenant:${key}`),
        } as never),
      );
    };
    return { store, state };
  }

  it.failing("its error arrives, and nothing is written past it", async () => {
    const database = newDatabase();
    const { store, state } = vault(database);
    const storage = idbStateStorage(store);
    await storage.setItem("k", "secret");
    state.locked = true;
    expect(await outcome(() => storage.setItem("k", "secret 2"))).toEqual(
      new Error("Vault is locked"),
    );
    expect(await get("k", createStore(database, "s"))).toBeUndefined();
    expect(state.calls).toBe(2);
  });

  it.failing(
    "a lost store for each tenant never gets another one's data",
    async () => {
      const [a, b] = [newDatabase(), newDatabase()];
      const stores = { a: createStore(a, "s"), b: createStore(b, "s") };
      let tenant: "a" | "b" = "b";
      const storage = idbStateStorage((mode, callback) =>
        stores[tenant](mode, callback),
      );
      await storage.setItem("k", "of b");
      tenant = "a";
      await storage.setItem("k", "of a");
      loseConnections();
      tenant = "b";
      expect(
        await outcome(() => storage.setItem("k", "new of b")),
      ).toMatchObject({
        name: "InvalidStateError",
      });
      expect(await get<string>("k", createStore(a, "s"))).toBe("of a");
    },
  );

  it.failing("it needs no `transaction.db`", async () => {
    const storage = idbStateStorage(async (_mode, callback) => {
      const request = { result: "v" } as IDBRequest;
      setTimeout(() => request.onsuccess?.({} as Event));
      return callback({ get: () => request } as never);
    });
    expect(await outcome(() => storage.getItem("k"))).toBe("v");
    expect(await outcome(() => storage.getItem("k"))).toBe("v");
  });

  it.failing("it may answer without calling the callback", async () => {
    const storage = idbStateStorage(async () => "cached" as never);
    expect(await outcome(() => storage.getItem("k"))).toBe("cached");
    expect(await outcome(() => storage.getItem("k"))).toBe("cached");
  });

  it.failing("a call that hangs doesn't block the next one", async () => {
    let calls = 0;
    const storage = idbStateStorage(() =>
      ++calls === 1 ? new Promise(() => {}) : Promise.resolve("v" as never),
    );
    expect(await outcome(() => storage.getItem("k"))).toBe("hangs");
    expect(await outcome(() => storage.getItem("k"))).toBe("v");
  });

  it.failing("it is called once when it fails", async () => {
    let calls = 0;
    const lost = new DOMException("lost", "InvalidStateError");
    const storage = idbStateStorage(() => {
      calls++;
      return Promise.reject(lost);
    });
    expect(await outcome(() => storage.getItem("k"))).toBe(lost);
    expect(calls).toBe(1);
  });
});

describe("the default store, as long as nothing is lost", () => {
  it.failing(
    "is the one of idb-keyval: one connection, and one order",
    async () => {
      const { idbStateStorage, kv } = await pageLoad();
      const opened = spyOn(indexedDB, "open");
      const storage = idbStateStorage();
      for (let run = 0; run < 50; run++) {
        await Promise.all([
          storage.setItem("k", "persist first"),
          kv.set("k", `direct second ${run}`),
        ]);
        expect(await kv.get<string>("k")).toBe(`direct second ${run}`);
      }
      expect(opened).toHaveBeenCalledTimes(1);
      opened.mockRestore();
    },
  );

  it.failing.each(["SecurityError", "InvalidStateError"])(
    "opens as often as idb-keyval alone when opening fails with %s",
    async (name) => {
      const { idbStateStorage } = await pageLoad();
      const direct = await freshIdbKeyval();
      const refused = new DOMException("refused", name);
      const opened = spyOn(indexedDB, "open").mockImplementation(() => {
        const request = { error: refused } as unknown as IDBOpenDBRequest;
        setTimeout(() => request.onerror?.({} as Event));
        return request;
      });
      const opens = async (load: () => unknown) => {
        const counts = [];
        for (let i = 0; i < 3; i++) {
          opened.mockClear();
          expect(await outcome(load)).toBe(refused);
          counts.push(opened.mock.calls.length);
        }
        return counts;
      };
      try {
        const alone = await opens(() => direct.get("k"));
        expect(await opens(() => idbStateStorage().getItem("k"))).toEqual(
          alone,
        );
      } finally {
        opened.mockRestore();
      }
    },
  );

  it.failing("fails on a server in the same way as idb-keyval", async () => {
    const { idbStateStorage, kv } = await pageLoad();
    /** Thrown at once, or a rejection. */
    const how = (call: () => Promise<unknown> | unknown) => {
      try {
        void Promise.resolve(call()).catch(() => {});
        return "rejects";
      } catch (error) {
        return (error as Error).name;
      }
    };
    const fake = globalThis.indexedDB;
    Reflect.deleteProperty(globalThis, "indexedDB");
    try {
      const direct = how(() => kv.get("k"));
      expect(how(() => idbStateStorage().getItem("k"))).toBe(direct);
    } finally {
      globalThis.indexedDB = fake;
    }
  });
});

it.failing("a reopened connection doesn't block another tab", async () => {
  const { idbStateStorage } = await pageLoad();
  const storage = idbStateStorage();
  await storage.setItem("k", "before");
  loseConnections();
  await storage.setItem("k", "after");

  const deleted = () =>
    new Promise((resolve) => {
      indexedDB.deleteDatabase("keyval-store").onsuccess = () =>
        resolve("deleted");
    });
  expect(await outcome(deleted)).toBe("deleted");
  await storage.setItem("k", "again");
  expect(await storage.getItem("k")).toBe("again");
});
