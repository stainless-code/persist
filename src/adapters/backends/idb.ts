// IndexedDB backend — peer `idb-keyval` >=4.0.0.
import type { UseStore } from "idb-keyval";
import { del, get, set } from "idb-keyval";

import type {
  CreateStorageOptions,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "../../core/persist-core";
import { createStorage, identityCodec } from "../../core/persist-core";

export interface IdbStorageOptions extends CreateStorageOptions {
  /**
   * Where to save, e.g. to namespace persisted state away from other idb-keyval
   * users: `[databaseName, storeName]`, or an `idb-keyval` store
   * (`createStore(dbName, storeName)`).
   *
   * Persist opens a lost connection again for names and for the default store.
   * A function is yours: it is called as it is, and has to do that itself.
   * @default idb-keyval's shared default store (`keyval-store` / `keyval`)
   */
  store?: UseStore | readonly [databaseName: string, storeName: string];
}

interface WaitingCall {
  turn: number;
  start: (db: IDBDatabase) => void;
  reject: (error: unknown) => void;
}

/** Counts the calls, to start them in this order after a loss. */
let turns = 0;

/** No transaction could start, so nothing was done and the call can be repeated. */
const isLost = (error: unknown) =>
  (error as Error | null)?.name === "InvalidStateError";

/**
 * A connection of Persist's own. It is opened by the first call, and again by
 * the next one after it was lost. Calls wait only while it opens.
 */
function connect(databaseName: string, storeName: string) {
  let db: IDBDatabase | undefined;
  let waiting: WaitingCall[] = [];

  const settle = (end: (call: WaitingCall) => void) => {
    const calls = waiting.sort((a, b) => a.turn - b.turn);
    waiting = [];
    for (const call of calls) {
      try {
        end(call);
      } catch (error) {
        call.reject(error);
      }
    }
  };

  const open = () => {
    const request = indexedDB.open(databaseName);
    request.onupgradeneeded = () => request.result.createObjectStore(storeName);
    request.onerror = () => settle((call) => call.reject(request.error));
    request.onsuccess = () => {
      const opened = (db = request.result);
      // Another tab may want to delete or upgrade the database.
      opened.onversionchange = () => opened.close();
      settle((call) => call.start(opened));
    };
  };

  return (turn = ++turns): UseStore =>
    (txMode, callback) =>
      new Promise((resolve, reject) => {
        const start = (from: IDBDatabase) => {
          const objectStore = from
            .transaction(storeName, txMode)
            .objectStore(storeName);
          // idb-keyval 4 passes no callback, and wants the object store.
          resolve(callback ? callback(objectStore) : (objectStore as never));
        };
        try {
          if (db) return start(db);
        } catch (error) {
          if (!isLost(error)) throw error;
          db = undefined;
        }
        if (waiting.length === 0) open();
        waiting.push({ turn, start, reject });
      });
}

type Connection = ReturnType<typeof connect>;

const connections = new Map<string, Connection>();

/** One connection for everything that is saved under the same names. */
function sharedConnection(names: readonly [string, string]): Connection {
  const key = JSON.stringify(names);
  const connection = connections.get(key) ?? connect(...names);
  connections.set(key, connection);
  return connection;
}

/** Runs a call of idb-keyval on a store. */
type Run = <T>(call: (store?: UseStore) => Promise<T>) => Promise<T>;

let hasWorked = false;
let replacement: Connection | undefined;

/**
 * idb-keyval's default store, until its connection is lost. Nobody can open that
 * one again, so a connection of Persist's own takes over. It takes a task to
 * open, and all calls that failed together are back by then.
 */
const runOnDefault: Run = (call) => {
  const turn = ++turns;
  if (replacement) return call(replacement(turn));
  return call().then(
    (result) => {
      hasWorked = true;
      return result;
    },
    (error) => {
      // Never worked: the browser refuses to open it, as some do in private mode.
      if (!hasWorked || !isLost(error)) throw error;
      replacement ??= sharedConnection(["keyval-store", "keyval"]);
      return call(replacement(turn));
    },
  );
};

/**
 * `StateStorage` over idb-keyval — fully async; maps idb-keyval's
 * `undefined`-for-missing to the `null` this seam expects. Generic over the
 * wire type: `string` for codec-encoded use, `StorageValue<S>` for the
 * structured-clone mode (see `createIdbStorage`). IndexedDB
 * unavailability (private-mode edge cases) surfaces as a
 * rejection on first use — reported via `onError` phase `"hydrate"` — not at
 * construction (`createStorage`'s sync try-guard can't see it).
 *
 * A forced close rejects what is under way. The next call opens the connection
 * again, unless `store` is a function (see {@link IdbStorageOptions}).
 */
export function idbStateStorage<TRaw = string>(
  store?: UseStore | readonly [databaseName: string, storeName: string],
): StateStorage<TRaw> {
  let run: Run = runOnDefault;
  if (typeof store === "function") {
    run = (call) => call(store);
  } else if (store) {
    const connection = sharedConnection(store);
    run = (call) => call(connection());
  }
  return {
    getItem: (name) =>
      run((use) => get<TRaw>(name, use)).then((value) => value ?? null),
    setItem: (name, value) => run((use) => set(name, value, use)),
    removeItem: (name) => run((use) => del(name, use)),
  };
}

/**
 * Build an IndexedDB-backed `PersistStorage` (via idb-keyval) —
 * **structured-clone mode**: IndexedDB stores the `StorageValue` envelope
 * NATIVELY, so `Set` / `Map` / `Date` round-trip via the structured-clone
 * algorithm with zero (de)serialization — no seroval, no JSON, and better
 * DevTools inspection (objects, not encoded strings). The payoff of the
 * generic wire-type seam (`StateStorage<TRaw>`).
 *
 * Codec use cases (encryption at rest, compression, legacy string payloads)
 * are a one-line composition over the core primitives instead of a second
 * factory:
 *
 * ```ts
 * createStorage(() => idbStateStorage(store), myEncryptedCodec, options);
 * ```
 *
 * Semantics vs `localStorage` backends:
 * hydration can't settle before first paint, so `useHydrated` gating is
 * mandatory rather than optional; IndexedDB fires no `storage` events, so
 * `crossTab` needs a `BroadcastChannel` bridge via `crossTabEventTarget`;
 * and `clearCorruptOnFailure` is inert here — the identity decode never
 * throws (structured clone can't truncate-corrupt the way strings can).
 *
 * @example
 * ```ts
 * import { createIdbStorage } from "@stainless-code/persist/backends/idb";
 *
 * const storage = createIdbStorage<Prefs>(); // Set/Map/Date just work
 * ```
 */
export function createIdbStorage<S>(
  options?: IdbStorageOptions,
): PersistStorage<S> | undefined {
  return createStorage<S, StorageValue<S>>(
    () => idbStateStorage<StorageValue<S>>(options?.store),
    identityCodec<S>(),
    options,
  );
}
