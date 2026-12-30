// zustand source adapter — peer `zustand` >=4.0.0.
import type { StoreApi } from "zustand";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/**
 * Persist a zustand store. zustand's `getState`/`setState`/`subscribe` map
 * directly to `PersistableSource`.
 *
 * @example
 * ```ts
 * import { create } from "zustand";
 * import { createJSONStorage } from "@stainless-code/persist";
 * import { persistStore } from "@stainless-code/persist/sources/zustand";
 * const store = create(() => ({ count: 0 }));
 * const persist = persistStore(store, { name: "count", storage: createJSONStorage(() => localStorage) });
 * ```
 */
export function persistStore<TState, TPersistedState = TState>(
  store: StoreApi<TState>,
  options: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  return persistSource(
    {
      store,
      getState: () => store.getState(),
      setState: (updater) => {
        const state = updater(store.getState());
        // Zustand spreads every object, also a list or a `Map`.
        const kind = Object.prototype.toString.call(state);
        if (kind === "[object Object]") store.setState(() => state);
        else store.setState(() => state, true);
      },
      subscribe: (listener) => {
        const unsub = store.subscribe(() => listener());
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
