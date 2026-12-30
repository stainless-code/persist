// BroadcastChannel cross-tab bridge — no peer dep (web global, browsers + Node 18+). For backends that fire no `storage` events (IndexedDB).
import type {
  CrossTabEventTarget,
  CrossTabStorageEvent,
  PersistStorage,
} from "../../core/persist-core";

export interface CreateBroadcastCrossTabOptions {
  /** BroadcastChannel name — all tabs sharing this name sync. */
  channelName: string;
}

export interface BroadcastCrossTab<S> {
  /** Pass as `crossTabEventTarget`. Listens for `message` events and dispatches
   *  storage-shaped events (storageArea: null → key-only matching in every tab). */
  crossTabEventTarget: CrossTabEventTarget;
  /** Wrap a base `PersistStorage` so writes/removes broadcast. Pass the result
   *  as `storage`. Preserves `raw`. */
  wrap: (storage: PersistStorage<S>) => PersistStorage<S>;
  /** Close the underlying channel — call from the persist `destroy()` path. */
  close: () => void;
}

/**
 * Bridge a `BroadcastChannel` as the cross-tab transport for backends that
 * fire no `storage` events (IndexedDB). Posts `storageArea: null` on every
 * event so key-only matching applies in every tab (each tab owns its own
 * backend instance — reference equality on `raw` would fail across tabs).
 *
 * @example
 * ```ts
 * import { createBroadcastCrossTab } from "@stainless-code/persist/transport/crosstab";
 * import { createIdbStorage } from "@stainless-code/persist/backends/idb";
 * import { persistStore } from "@stainless-code/persist/sources/tanstack-store";
 *
 * const bridge = createBroadcastCrossTab({ channelName: "app:prefs" })!;
 * const persist = persistStore(store, {
 *   name: "app:prefs:v1",
 *   storage: bridge.wrap(createIdbStorage()!),
 *   crossTab: true,
 *   crossTabEventTarget: bridge.crossTabEventTarget,
 * });
 * // on teardown: persist.destroy(); bridge.close();
 * ```
 */
export function createBroadcastCrossTab<S>(
  options: CreateBroadcastCrossTabOptions,
): BroadcastCrossTab<S> | undefined {
  if (typeof BroadcastChannel === "undefined") {
    return undefined;
  }

  const channel = new BroadcastChannel(options.channelName);
  const handlerMap = new Map<
    (event: CrossTabStorageEvent) => void,
    (event: MessageEvent) => void
  >();

  const crossTabEventTarget: CrossTabEventTarget = {
    addEventListener(_type, listener) {
      const handler = (event: MessageEvent) => {
        const { key, newValue } = event.data as CrossTabStorageEvent;
        if (key !== null && newValue === null) saved.delete(key);
        listener(event.data as CrossTabStorageEvent);
      };
      handlerMap.set(listener, handler);
      channel.addEventListener("message", handler);
    },
    removeEventListener(_type, listener) {
      const handler = handlerMap.get(listener);
      if (handler) {
        channel.removeEventListener("message", handler);
        handlerMap.delete(listener);
      }
    },
  };

  /** The latest save of this tab for each name, until it fails or a tab removes it. */
  const saved = new Map<string, object>();

  function postMessage(message: CrossTabStorageEvent) {
    try {
      channel.postMessage(message);
    } catch {
      // closed channel — swallow so a settled write microtask doesn't throw
    }
  }

  return {
    crossTabEventTarget,
    wrap(storage) {
      /** Only a look: a load could delete what it can't read. When in doubt, it is there. */
      const isThere = (name: string): boolean | Promise<boolean> => {
        try {
          const entry = storage.peek
            ? storage.peek(name)
            : storage.getItem(name);
          return entry instanceof Promise
            ? entry.then(
                (value) => value != null,
                () => true,
              )
            : entry != null;
        } catch {
          return true;
        }
      };
      return {
        getItem: (name, onBroken) => storage.getItem(name, onBroken),
        ...(storage.peek && { peek: (name) => storage.peek!(name) }),
        raw: storage.raw,
        setItem(name, value) {
          const result = storage.setItem(name, value);
          const mine = {};
          saved.set(name, mine);
          Promise.resolve(result)
            .then(() => {
              postMessage({
                key: name,
                newValue: "1",
                storageArea: null,
              });
            })
            .catch(() => {
              // write failed — persist-core handles the error via `result`;
              // don't broadcast a write that didn't land (and don't leak the rejection).
              if (saved.get(name) === mine) saved.delete(name);
            });
          return result;
        },
        removeItem(name) {
          // Nothing is told when nothing was there, or two tabs that answer a removal with
          // another one would never end.
          const wasThere = saved.delete(name) || isThere(name);
          const result = storage.removeItem(name);
          const tell = (isNews: boolean) => {
            if (isNews)
              postMessage({ key: name, newValue: null, storageArea: null });
          };
          if (!(wasThere instanceof Promise || result instanceof Promise))
            return tell(wasThere);
          // Whoever waits for this may leave the page then, and nothing is sent any more.
          return Promise.all([wasThere, result]).then(([isNews]) =>
            tell(isNews),
          );
        },
      };
    },
    close() {
      for (const handler of handlerMap.values()) {
        channel.removeEventListener("message", handler);
      }
      handlerMap.clear();
      channel.close();
    },
  };
}
