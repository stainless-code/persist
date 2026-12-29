import type { Component } from "svelte";

import { draw, erase } from "./draw";
// Your app compiles this one, with its own version of Svelte.
import PersistPanel from "./PersistPanel.svelte";

/** A plugin for `@tanstack/svelte-devtools`. */
export interface PersistDevtoolsPlugin {
  id: string;
  name: string;
  component: Component<any>;
  props: Record<string, unknown>;
}

/**
 * The Persist panel for TanStack Devtools: what is saved right now, and what a reload
 * would bring back. Every store shows up by itself. It does nothing in production.
 */
export const persistDevtools = (): PersistDevtoolsPlugin => ({
  id: "persist",
  name: "Persist",
  component: PersistPanel,
  props: { draw, erase },
});
