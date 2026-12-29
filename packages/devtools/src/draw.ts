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

/** The panel is a file of its own that is only asked for in development. */
const withPanel = (use: (panel: typeof import("./panel")) => void): void => {
  // The `import` has to be inside the condition: after an early `return`, some bundlers
  // would keep the file for production. A page without a bundler has no `process`.
  try {
    if (process.env.NODE_ENV === "development") {
      import("./panel").then(use).catch((error: unknown) => {
        console.error("[persist-devtools] The panel can’t be shown:", error);
      });
    }
  } catch {}
};

/** Draw the panel into an element, or draw it again with new props. */
export const draw = (element: HTMLElement, props: PanelProps): void => {
  latest.set(element, props);
  withPanel((panel) => {
    forget(panel);
    const now = latest.get(element);
    if (now) panel.mount(element, now);
  });
};

export const erase = (element: HTMLElement): void => {
  if (!latest.delete(element)) return;
  withPanel((panel) => {
    if (!latest.has(element)) panel.unmount(element);
  });
};
