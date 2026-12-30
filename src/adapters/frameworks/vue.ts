// Vue hydration adapter — peer `vue` >=3.3.0.
import {
  getCurrentInstance,
  hasInjectionContext,
  inject,
  onMounted,
  onScopeDispose,
  shallowRef,
  ssrContextKey,
} from "vue";
import type { Ref } from "vue";

import type { HydrationSignal } from "../../core/hydration";

/**
 * Mount a `HydrationSignal` into Vue's reactivity. Returns a `Ref<boolean>`;
 * call inside `setup()` or an `effectScope()` — the subscription is cleaned up
 * via `onScopeDispose` (the scope owns teardown). Null/undefined signal → a
 * ref that stays `true`. Renders `true` on the server, and in the browser too while Vue
 * takes over a page from there.
 *
 * @example
 * ```ts
 * // inside setup() — onScopeDispose is active
 * const hydrated = useHydrated(prefsHydration);
 * // <Skeleton v-if="!hydrated" /><PrefsPanel v-else />
 * ```
 */
export function useHydrated(
  signal: HydrationSignal | null | undefined,
): Ref<boolean> {
  const hydrated = shallowRef(true);
  // Only a server has this context. There is nothing to wait for there.
  const isServer =
    hasInjectionContext() && inject(ssrContextKey, undefined) !== undefined;
  if (signal && !isServer) {
    const update = () => {
      hydrated.value = signal.isHydrated();
    };
    // Vue has given the component its place in the page already, so it is from a server.
    if (getCurrentInstance()?.vnode.el) onMounted(update);
    else update(); // pull-model: read the initial value ourselves
    const unsubscribe = signal.subscribeHydrated(update);
    onScopeDispose(unsubscribe);
  }
  return hydrated;
}
