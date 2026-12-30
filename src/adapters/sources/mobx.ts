// mobx source adapter — peer `mobx` >=6.0.0.
import { observe, runInAction, toJS } from "mobx";

import type { PersistApi, PersistOptions } from "../../core/persist-core";
import { persistSource } from "../../core/persist-core";

/**
 * Whether two copies by `toJS` of one object are still the same. It copies plain
 * containers and hands on everything else, so all the rest has to be identical.
 */
function isUntouched(a: unknown, b: unknown, seen = new Map()): boolean {
  if (Object.is(a, b)) return true;
  if (typeof a !== "object" || typeof b !== "object" || !a || !b) return false;
  if (seen.has(a)) return seen.get(a) === b;
  seen.set(a, b);
  const kind = Object.getPrototypeOf(a);
  if (kind !== Object.getPrototypeOf(b)) return false;
  if (kind === Map.prototype || kind === Set.prototype) {
    return isUntouched(
      [...(a as Set<unknown>)],
      [...(b as Set<unknown>)],
      seen,
    );
  }
  if (kind !== Object.prototype && kind !== Array.prototype) return false;
  // Entries keep the order of the keys, which can matter, and a list its length.
  const [mine, others] = [Object.entries(a), Object.entries(b)];
  return (
    (a as unknown[]).length === (b as unknown[]).length &&
    mine.length === others.length &&
    mine.every(
      ([key, value], i) =>
        key === others[i]![0] && isUntouched(value, others[i]![1], seen),
    )
  );
}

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
      store: observable,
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
          if (Array.isArray(next) && Array.isArray(observable))
            observable.length = next.length;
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
