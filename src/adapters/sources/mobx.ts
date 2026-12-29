// mobx source adapter — peer `mobx` >=6.0.0.
import { observe, runInAction, toJS } from "mobx";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/**
 * Persist a mobx observable object. `toJS` for reads, `Object.assign` for
 * writes, `observe` for change tracking.
 *
 * @example
 * ```ts
 * import { observable } from "mobx";
 * import { persistObservable } from "@stainless-code/persist/sources/mobx";
 * const state = observable.object({ count: 0 });
 * const persist = persistObservable(state, { name: "count" });
 * ```
 */
export function persistObservable<
  TState extends object,
  TPersistedState = TState,
>(
  observable: TState,
  options: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  // Loading merges into the live object, so that a field that wasn't saved
  // stays the same object. Only what is saved has to be a copy.
  let isMerging = false;
  return persistSource(
    {
      getState: () => (isMerging ? observable : toJS(observable)),
      setState: (updater) => {
        // runInAction — Object.assign on an observable throws under
        // `configure({ enforceActions: "always" })` outside an action.
        runInAction(() => {
          isMerging = true;
          try {
            Object.assign(observable, updater(observable));
          } finally {
            isMerging = false;
          }
        });
      },
      subscribe: (listener) => {
        const unsub = observe(observable, () => listener());
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
