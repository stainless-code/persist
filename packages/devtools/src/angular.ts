import { effect } from "@angular/core";

import { draw, erase } from "./draw";
import type { PanelProps } from "./draw";

/** A plugin for `@tanstack/angular-devtools`. */
export interface PersistDevtoolsPlugin {
  id: string;
  name: string;
  render: () => (inputs: () => PanelProps, element: HTMLElement) => () => void;
}

/**
 * The Persist panel for TanStack Devtools: what is saved right now, and what a reload
 * would bring back. Every store shows up by itself. It does nothing in production.
 */
export const persistDevtools = (): PersistDevtoolsPlugin => ({
  id: "persist",
  name: "Persist",
  render: () => (inputs, element) => {
    // The shell calls this where `effect` is allowed.
    const drawing = effect(() => draw(element, inputs()));
    return () => {
      drawing.destroy();
      erase(element);
    };
  },
});
