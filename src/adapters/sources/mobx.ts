// mobx source adapter — peer `mobx` >=6.0.0.
import { observe, runInAction, toJS } from "mobx";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { isUntouched, persistSource } from "../../core/persist-core";

/**
 * Persist a mobx observable object. `toJS` for reads, assignments for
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
  // The fields of the copy that a merge got, as they were then.
  let given = {} as TState;
  return persistSource(
    {
      tellsLater: false,
      getState: () => {
        const copy = toJS(observable);
        given = { ...copy };
        return copy;
      },
      setState: (updater) => {
        // runInAction — Object.assign on an observable throws under
        // `configure({ enforceActions: "always" })` outside an action.
        runInAction(() => {
          const next = updater(toJS(observable));
          // A field that the merge gave back as it was stays the object it is, such
          // as a store that this one refers to.
          const now = toJS(observable);
          for (const key of Object.keys(next) as (keyof TState)[]) {
            const isBack =
              next[key] === given[key] && isUntouched(next[key], now[key]);
            if (!isBack) observable[key] = next[key];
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
