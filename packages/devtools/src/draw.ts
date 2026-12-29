/** What the shell of TanStack Devtools gives a panel. */
export interface PanelProps {
  theme: "dark" | "light";
  devtoolsOpen: boolean;
}

const latest = new Map<HTMLElement, PanelProps>();

/** An element the shell has replaced, for example in its detached window. */
const forget = (panel: typeof import("./panel")) => {
  for (const element of latest.keys()) {
    if (element.isConnected) continue;
    latest.delete(element);
    panel.unmount(element);
  }
};

/**
 * Draw the panel into an element, or draw it again with new props. The panel is a file
 * of its own that is only asked for here. The `import` has to be inside the condition:
 * after an early `return`, some bundlers would keep it for production.
 */
export const draw = (element: HTMLElement, props: PanelProps): void => {
  if (process.env.NODE_ENV === "development") {
    latest.set(element, props);
    void import("./panel").then((panel) => {
      forget(panel);
      const now = latest.get(element);
      if (now) panel.mount(element, now);
    });
  }
};

export const erase = (element: HTMLElement): void => {
  if (process.env.NODE_ENV === "development" && latest.delete(element)) {
    void import("./panel").then((panel) => {
      if (!latest.has(element)) panel.unmount(element);
    });
  }
};
