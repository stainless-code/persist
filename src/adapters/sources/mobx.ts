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
  const [mine, others] = [a, b] as Record<string, unknown>[];
  const keys = Object.keys(mine!);
  return (
    keys.length === Object.keys(others!).length &&
    keys.every(
      (key) => key in others! && isUntouched(mine![key], others![key], seen),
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
  return persistSource(
    {
      getState: () => toJS(observable),
      setState: (updater) => {
        // runInAction — Object.assign on an observable throws under
        // `configure({ enforceActions: "always" })` outside an action.
        runInAction(() => {
          const next = updater(toJS(observable));
          // `next` holds copies. A field that wasn't loaded stays the object it is,
          // such as a store that this one refers to.
          const now = toJS(observable);
          for (const key of Object.keys(next) as (keyof TState)[]) {
            if (!isUntouched(next[key], now[key])) observable[key] = next[key];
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
