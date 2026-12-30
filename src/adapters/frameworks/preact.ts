// Preact hydration adapter — peer `preact` >=10.19.0 (useSyncExternalStore via preact/compat).
import { useSyncExternalStore } from "preact/compat";

import type { HydrationSignal } from "../../core/hydration";

export interface UseHydratedResult {
  hydrated: boolean;
}

const noopSubscribe: (listener: () => void) => () => void = () => () => {};
const alwaysTrue: () => boolean = () => true;

/**
 * Mount a `HydrationSignal` into Preact. Null signal → `hydrated: true`.
 *
 * On a server, it is `true` when there is no storage, and otherwise what the store says.
 * Preact can't tell when it takes over a page from there, so the first render in the
 * browser may differ. Preact corrects that inside of an element, but not directly in the
 * root that `hydrate` gets.
 *
 * @example
 * ```ts
 * import { useHydrated } from "@stainless-code/persist/frameworks/preact";
 * const { hydrated } = useHydrated(prefsHydration);
 * if (!hydrated) return <Skeleton />;
 * ```
 */
export function useHydrated(
  signal: HydrationSignal | null | undefined,
): UseHydratedResult {
  const subscribe = signal?.subscribeHydrated ?? noopSubscribe;
  const getSnapshot = signal?.isHydrated ?? alwaysTrue;
  const hydrated = useSyncExternalStore(subscribe, getSnapshot);
  return { hydrated };
}
