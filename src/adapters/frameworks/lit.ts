// Lit hydration adapter — peer `lit` >=3.0.0.
import type {
  ReactiveController,
  ReactiveControllerHost,
  ReactiveElement,
} from "lit";

import type { HydrationSignal } from "../../core/hydration";

/**
 * Lit `ReactiveController` over `HydrationSignal` — gate with `hydrated`.
 * Construct on the host (`addController`); subscribe on connect, tear down on
 * disconnect. Null signal → `hydrated` stays `true`. It is `true` on the server as well,
 * and for the first render of an element that comes from there.
 *
 * @example
 * ```ts
 * import { LitElement, html } from "lit";
 * import { HydrationController } from "@stainless-code/persist/frameworks/lit";
 *
 * class PrefsEl extends LitElement {
 *   #hydration = new HydrationController(this, prefsHydration);
 *   render() {
 *     return this.#hydration.hydrated
 *       ? html`<prefs-panel></prefs-panel>`
 *       : html`<skeleton-el></skeleton-el>`;
 *   }
 * }
 * ```
 */
export class HydrationController implements ReactiveController {
  readonly #host: ReactiveControllerHost;
  readonly #signal: HydrationSignal | null | undefined;
  #unsubscribe: (() => void) | undefined;
  /** Until the first render, which has to be the same as on the server. */
  #isFromServer: boolean;

  constructor(
    host: ReactiveControllerHost,
    signal: HydrationSignal | null | undefined,
  ) {
    this.#host = host;
    // There is nothing to wait for on a server.
    this.#signal = typeof document === "undefined" ? null : signal;
    // A new element gets its shadow root later. One from a server has it already.
    const { shadowRoot, hasUpdated } = host as Partial<ReactiveElement>;
    this.#isFromServer = !!shadowRoot && !hasUpdated;
    host.addController(this);
  }

  get hydrated(): boolean {
    if (!this.#signal || this.#isFromServer) return true;
    return this.#signal.isHydrated();
  }

  hostConnected(): void {
    if (!this.#signal) return;
    this.#unsubscribe = this.#signal.subscribeHydrated(() => {
      this.#host.requestUpdate();
    });
    // Pull-model attach: re-read snapshot (covers hydrate-before-connect and
    // reconnect during rehydrate's false window).
    this.#host.requestUpdate();
  }

  hostUpdated(): void {
    if (!this.#isFromServer) return;
    this.#isFromServer = false;
    if (this.hydrated) return;
    // Lit warns of an update that is asked for in an update.
    void this.#host.updateComplete.then(() => this.#host.requestUpdate());
  }

  hostDisconnected(): void {
    this.#unsubscribe?.();
    this.#unsubscribe = undefined;
  }
}
