import { draw } from "./draw";
import type { PanelProps } from "./draw";

/** A plugin for the TanStack Devtools of React, Preact, Solid, or without a framework. */
export interface PersistDevtoolsPlugin {
  id: string;
  name: string;
  /** `any`, because each framework has its own type for "nothing to render". */
  render: (element: HTMLElement, props: PanelProps) => any;
}

/**
 * The Persist panel for TanStack Devtools: what is saved right now, and what a reload
 * would bring back. Every store shows up by itself. It does nothing in production.
 *
 * @example
 * ```tsx
 * <TanStackDevtools plugins={[persistDevtools()]} />
 * ```
 */
export const persistDevtools = (): PersistDevtoolsPlugin => ({
  id: "persist",
  name: "Persist",
  render(element, props) {
    draw(element, props);
    return null;
  },
});
