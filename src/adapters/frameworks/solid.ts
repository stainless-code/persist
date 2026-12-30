// Solid hydration adapter — peer `solid-js` >=1.6.0, so the same code runs in Solid 1 and 2.
import { createSignal, onCleanup } from "solid-js";
import type { Accessor } from "solid-js";

import type { HydrationSignal } from "../../core/hydration";

const alwaysTrue: Accessor<boolean> = () => true;

/**
 * A component may start a load itself. Solid 2 only lets it change a signal with
 * `ownedWrite`, which Solid 1 doesn't know and ignores.
 */
const signalOptions = { name: "hydrated", ownedWrite: true };

/**
 * Mount a `HydrationSignal` into the reactivity of Solid 1 or 2. Returns an
 * `Accessor<boolean>` — read it in a reactive scope (JSX/memo/effect).
 * Null/undefined signal → always `true`; the subscription is owned by the
 * reactive scope and cleaned up on scope dispose. Renders `true` on the server.
 *
 * @example
 * ```tsx
 * import { Show } from "solid-js";
 * const hydrated = useHydrated(prefsHydration);
 * return <Show when={hydrated()} fallback={<Placeholder />}><Prefs /></Show>;
 * ```
 */
export function useHydrated(
  signal: HydrationSignal | null | undefined,
): Accessor<boolean> {
  if (!signal) return alwaysTrue;
  const [hydrated, setHydrated] = createSignal(
    signal.isHydrated(),
    signalOptions,
  );
  onCleanup(
    signal.subscribeHydrated(() => {
      setHydrated(signal.isHydrated());
    }),
  );
  return hydrated;
}
