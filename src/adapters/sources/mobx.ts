// mobx source adapter — peer `mobx` >=6.0.0.
import { isObservableProp, observe, runInAction, toJS } from "mobx";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/** An object that isn't observed belongs to somebody else, such as the store around this. */
const isWayOut = (live: Record<string, unknown>, key: string): boolean =>
  typeof live[key] === "object" &&
  live[key] !== null &&
  !isObservableProp(live, key);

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
  return persistSource(
    {
      getState: () => toJS(observable) as TState,
      setState: (updater) => {
        // runInAction — Object.assign on an observable throws under
        // `configure({ enforceActions: "always" })` outside an action.
        runInAction(() => {
          const next = updater(toJS(observable) as TState);
          Object.assign(observable, next);
        });
      },
      replaceState: (state) =>
        runInAction(() => {
          const live = observable as Record<string, unknown>;
          const next = state as Record<string, unknown>;
          for (const key of Object.keys({ ...live, ...next })) {
            if (!(key in next)) delete live[key];
            else if (live[key] !== next[key] && !isWayOut(live, key)) {
              live[key] = next[key];
            }
          }
        }),
      subscribe: (listener) => {
        const unsub = observe(observable, () => listener());
        return { unsubscribe: unsub };
      },
    },
    options,
  );
}
