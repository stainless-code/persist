// Solid hydration adapter — peer `solid-js` >=1.6.0, so the same code runs in Solid 1 and 2.
import { createSignal, onCleanup } from "solid-js";
import * as solid from "solid-js";
import type { Accessor } from "solid-js";

import type { HydrationSignal } from "../../core/hydration";

const alwaysTrue: Accessor<boolean> = () => true;

/**
 * A component may start a load itself. Solid 2 only lets it change a signal with
 * `ownedWrite`, which Solid 1 doesn't know and ignores.
 */
const signalOptions = { name: "hydrated", ownedWrite: true };

/**
 * What Solid knows about a page from a server. Solid 2 has it as well, but not in its
 * types. `context` is there while a server renders, and in Solid 1 also while the browser
 * takes over the page. Only there, it has a `registry`. In Solid 2, that is `hydrating`.
 */
interface SharedConfig {
  context?: unknown;
  registry?: unknown;
  hydrating?: boolean;
}
const { sharedConfig } = solid as { sharedConfig?: SharedConfig };

/**
 * Mount a `HydrationSignal` into the reactivity of Solid 1 or 2. Returns an
 * `Accessor<boolean>` — read it in a reactive scope (JSX/memo/effect).
 * Null/undefined signal → always `true`; the subscription is owned by the
 * reactive scope and cleaned up on scope dispose. Renders `true` on the server, and in
 * the browser too while Solid takes over a page from there.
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
  const { context, registry, hydrating } = sharedConfig ?? {};
  const isFromServer = !!hydrating || !!(context && registry);
  const isServer = !!context && !isFromServer;
  if (!signal || isServer) return alwaysTrue;

  const [hydrated, setHydrated] = createSignal(
    isFromServer || signal.isHydrated(),
    signalOptions,
  );
  const update = () => {
    setHydrated(signal.isHydrated());
  };
  onCleanup(signal.subscribeHydrated(update));
  // Asked again, as the state may have been loaded while subscribing. For a page from a
  // server, that waits until Solid has taken over this part of it.
  if (isFromServer) queueMicrotask(update);
  else update();
  return hydrated;
}
