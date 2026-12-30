// Angular signals hydration adapter — peer `@angular/core` >=17.0.0 (signals).
import {
  afterNextRender,
  effect,
  ElementRef,
  inject,
  PLATFORM_ID,
  signal,
} from "@angular/core";
import type { Signal } from "@angular/core";

import type { HydrationSignal } from "../../core/hydration";

const alwaysTrue = signal(true);

/**
 * Mount a `HydrationSignal` into Angular signals. Call inside a component's
 * injection context (`effect()` requires it). Renders `true` on the server, and in the
 * browser too for the first render of a page from a server.
 *
 * @example
 * ```ts
 * import { useHydrated } from "@stainless-code/persist/frameworks/angular";
 * // in a component
 * hydrated = useHydrated(prefsHydration);
 * // template: @if (hydrated()) { <Prefs /> } @else { <Skeleton /> }
 * ```
 */
export function useHydrated(
  signalSource: HydrationSignal | null | undefined,
): Signal<boolean> {
  // The value that `isPlatformServer` of `@angular/common` looks for.
  if (!signalSource || inject(PLATFORM_ID) === "server") return alwaysTrue;
  // An element that Angular has made is still empty here, so one with content is from a
  // server. The first render has to say the same as there.
  const host = inject<ElementRef<Node>>(ElementRef, { optional: true });
  const isFromServer = host?.nativeElement.hasChildNodes?.() === true;
  const isReady = signal(!isFromServer);
  if (isFromServer) afterNextRender(() => isReady.set(true));

  const hydrated = signal(isFromServer || signalSource.isHydrated());
  effect((onCleanup) => {
    if (!isReady()) return;
    // `effect()` runs after the current change-detection cycle, so a hydration
    // transition between signal creation and effect attach would leave the
    // signal stale. Re-read at attach time to close that gap.
    const unsubscribe = signalSource.subscribeHydrated(() => {
      hydrated.set(signalSource.isHydrated());
    });
    hydrated.set(signalSource.isHydrated());
    onCleanup(unsubscribe);
  });
  return hydrated.asReadonly();
}
