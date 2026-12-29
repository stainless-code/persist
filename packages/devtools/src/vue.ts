import {
  defineComponent,
  h,
  onBeforeUnmount,
  onMounted,
  shallowRef,
  watch,
} from "vue";
import type { Component, PropType } from "vue";

import { draw, erase } from "./draw";
import type { PanelProps } from "./draw";

/** A plugin for `@tanstack/vue-devtools`. */
export interface PersistDevtoolsPlugin {
  id: string;
  name: string;
  component: Component;
}

const PersistPanel = defineComponent({
  name: "PersistPanel",
  inheritAttrs: false,
  props: {
    theme: { type: String as PropType<PanelProps["theme"]>, default: "light" },
    devtoolsOpen: { type: Boolean, default: true },
  },
  setup(props) {
    const element = shallowRef<HTMLElement>();
    const update = () => {
      if (element.value) draw(element.value, { ...props });
    };
    onMounted(update);
    watch(() => ({ ...props }), update);
    onBeforeUnmount(() => {
      if (element.value) erase(element.value);
    });
    return () => h("div", { ref: element, style: { height: "100%" } });
  },
});

/**
 * The Persist panel for TanStack Devtools: what is saved right now, and what a reload
 * would bring back. Every store shows up by itself. It does nothing in production.
 */
export const persistDevtools = (): PersistDevtoolsPlugin => ({
  id: "persist",
  name: "Persist",
  component: PersistPanel,
});
