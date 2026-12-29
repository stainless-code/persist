// IndexedDB backend — peer `idb-keyval` >=4.0.0.
import type { UseStore } from "idb-keyval";
import { createStore, del, get, set } from "idb-keyval";

import type {
  CreateStorageOptions,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "../../core/persist-core";
import { createStorage, identityCodec } from "../../core/persist-core";

export interface IdbStorageOptions extends CreateStorageOptions {
  /**
   * Custom `idb-keyval` store (`createStore(dbName, storeName)`) — e.g. to
   * namespace persisted state away from other idb-keyval users.
   * Its connection can be opened again once a load, save or removal has used it.
   * @default idb-keyval's shared default store (`keyval-store` / `keyval`)
   */
  store?: UseStore;
}

/**
 * A `UseStore` that opens its database again when the browser has closed the
 * connection, which can happen without a `close` event. A call is repeated
 * once, and only if its transaction never started, so nothing is done twice.
 *
 * Calls start one after another. A newer save can't overtake an older one that
 * waits for the new connection, and that connection is opened once for all.
 */
function reopening(
  store: UseStore | undefined,
  names?: [dbName: string, storeName: string],
): UseStore {
  let current = store;
  let lastStart: Promise<unknown> = Promise.resolve();

  return (txMode, callback) =>
    new Promise((resolve, reject) => {
      const start = () =>
        new Promise<void>((started, notStarted) => {
          let running = false;
          const onStart = (objectStore: IDBObjectStore) => {
            running = true;
            // The only way to learn the names of a custom store.
            names = [objectStore.transaction.db.name, objectStore.name];
            started();
          };
          // Opened here and not earlier: a server has no IndexedDB. `async`, so
          // that everything thrown is a rejection.
          const run = async () =>
            (current ??= createStore(...names!))(
              txMode,
              // idb-keyval 4 passes no callback, and resolves to the object store.
              callback &&
                ((objectStore) => {
                  onStart(objectStore);
                  return callback(objectStore);
                }),
            );
          run().then(
            (result) => {
              if (!callback) onStart(result as IDBObjectStore);
              resolve(result);
            },
            (error) => (running ? reject(error) : notStarted(error)),
          );
        });

      lastStart = lastStart
        .then(start)
        .catch((error) => {
          // The connection is fine, the object store isn't there.
          if (error?.name === "NotFoundError") throw error;
          if (names) current = undefined;
          return start();
        })
        .catch(reject);
    });
}

// One for each store, so that everything using it shares a connection and an order.
const custom = new WeakMap<UseStore, UseStore>();
// Not idb-keyval's own default store: that one can't be opened again.
const shared = reopening(undefined, ["keyval-store", "keyval"]);

function reopeningFor(store: UseStore | undefined): UseStore {
  if (!store) return shared;
  let found = custom.get(store);
  if (!found) custom.set(store, (found = reopening(store)));
  return found;
}

/**
 * `StateStorage` over idb-keyval — fully async; maps idb-keyval's
 * `undefined`-for-missing to the `null` this seam expects. Generic over the
 * wire type: `string` for codec-encoded use, `StorageValue<S>` for the
 * structured-clone mode (see `createIdbStorage`). IndexedDB
 * unavailability (private-mode edge cases) surfaces as a
 * rejection on first use — reported via `onError` phase `"hydrate"` — not at
 * construction (`createStorage`'s sync try-guard can't see it).
 *
 * A connection that the browser has closed is opened again. Only a save that was
 * under way at that moment is rejected.
 */
export function idbStateStorage<TRaw = string>(
  store?: UseStore,
): StateStorage<TRaw> {
  const use = reopeningFor(store);
  return {
    getItem: (name) => get<TRaw>(name, use).then((value) => value ?? null),
    setItem: (name, value) => set(name, value, use),
    removeItem: (name) => del(name, use),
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
