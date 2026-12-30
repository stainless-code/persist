import "@angular/compiler";
import { realpathSync } from "node:fs";
import { join } from "node:path";

import {
  Component as NgComponent,
  inject,
  PendingTasks,
  provideZonelessChangeDetection,
} from "@angular/core";
import {
  bootstrapApplication,
  provideClientHydration,
} from "@angular/platform-browser";
import {
  provideServerRendering,
  renderApplication,
} from "@angular/platform-server";
import {
  hydrate as hydratePreact,
  h as preactH,
  render as renderPreact,
} from "preact";
import { renderToString as preactToString } from "preact-render-to-string";
import { createElement } from "react";
import { createRoot, hydrateRoot } from "react-dom/client";
import { renderToString as reactToString } from "react-dom/server";
import { hydrate as hydrateSvelte, mount, unmount } from "svelte";
import { compile } from "svelte/compiler";
import * as svelteClient from "svelte/internal/client";
import * as svelteServer from "svelte/internal/server";
import { render as svelteToString } from "svelte/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createApp, createSSRApp, h as vueH } from "vue";
import { renderToString as vueToString } from "vue/server-renderer";

import * as angular from "../src/adapters/frameworks/angular";
import * as preact from "../src/adapters/frameworks/preact";
import * as react from "../src/adapters/frameworks/react";
import { hydratedRune } from "../src/adapters/frameworks/svelte";
import { hydratedStore } from "../src/adapters/frameworks/svelte-store";
import * as vue from "../src/adapters/frameworks/vue";
import type { HydrationSignal } from "../src/core/hydration";
import { toHydrationSignal } from "../src/core/hydration";
import { createJSONStorage, persistSource } from "../src/core/persist-core";
import { createMockSource } from "../src/testing/mock-source";
import { until } from "../src/testing/until";

/** Shows `<p>page</p>` when hydrated, and `<i>placeholder</i>` before. */
interface Framework {
  /** What its server renders. */
  toHtml: (signal: HydrationSignal) => string | Promise<string>;
  /**
   * Starts the app in the browser, on the page from the server or in an empty one. It makes
   * the store when all is ready, as its load begins at once.
   */
  start: (
    createSignal: () => HydrationSignal,
    root: HTMLElement,
    isFromServer: boolean,
  ) => unknown;
}

const PAGE = "page";
const PLACEHOLDER = "placeholder";
const stops: (() => unknown)[] = [];

/** One app for both places, or Angular doesn't recognize its templates in the browser. */
const angularApp = (() => {
  let signal: HydrationSignal;
  class Panel {
    hydrated = angular.useHydrated(signal);
  }
  NgComponent({
    selector: "x-panel",
    template: `@if (hydrated()) {<p>${PAGE}</p>} @else {<i>${PLACEHOLDER}</i>}`,
  })(Panel);
  class App {
    constructor() {
      if (typeof document === "undefined") return;
      // As with a request that is still on its way. Until it is over, Angular keeps what it
      // doesn't need of the page from the server.
      void inject(PendingTasks).run(
        () => new Promise((resolve) => setTimeout(resolve, 40)),
      );
    }
  }
  NgComponent({
    selector: "app-root",
    imports: [Panel],
    template: "<x-panel />",
  })(App);
  return (of: HydrationSignal) => {
    signal = of;
    return App;
  };
})();

const frameworks: Record<string, Framework> = {
  React: (() => {
    const App = ({ signal }: { signal: HydrationSignal }) =>
      react.useHydrated(signal).hydrated
        ? createElement("p", null, PAGE)
        : createElement("i", null, PLACEHOLDER);
    return {
      toHtml: (signal) =>
        reactToString(
          createElement("main", null, createElement(App, { signal })),
        ),
      start(createSignal, root, isFromServer) {
        const signal = createSignal();
        const app = createElement("main", null, createElement(App, { signal }));
        const it = isFromServer ? hydrateRoot(root, app) : createRoot(root);
        if (!isFromServer) it.render(app);
        stops.push(() => it.unmount());
      },
    };
  })(),

  Preact: (() => {
    const App = ({ signal }: { signal: HydrationSignal }) =>
      preact.useHydrated(signal).hydrated
        ? preactH("p", null, PAGE)
        : preactH("i", null, PLACEHOLDER);
    return {
      toHtml: (signal) =>
        preactToString(preactH("main", null, preactH(App, { signal }))),
      start(createSignal, root, isFromServer) {
        const signal = createSignal();
        (isFromServer ? hydratePreact : renderPreact)(
          preactH("main", null, preactH(App, { signal })),
          root,
        );
        stops.push(() => renderPreact(null, root));
      },
    };
  })(),

  Vue: (() => {
    const Panel = {
      props: ["signal"],
      setup({ signal }: { signal: HydrationSignal }) {
        const hydrated = vue.useHydrated(signal);
        return () =>
          hydrated.value ? vueH("p", PAGE) : vueH("i", PLACEHOLDER);
      },
    };
    const App = {
      props: ["signal"],
      setup:
        ({ signal }: { signal: HydrationSignal }) =>
        () =>
          vueH("main", [vueH(Panel, { signal })]),
    };
    return {
      toHtml: (signal) => vueToString(createSSRApp(App, { signal })),
      start(createSignal, root, isFromServer) {
        const signal = createSignal();
        const app = (isFromServer ? createSSRApp : createApp)(App, { signal });
        app.mount(root);
        stops.push(() => app.unmount());
      },
    };
  })(),

  "Svelte 5": svelte(
    "const hydrated = use(signal);",
    "hydrated.current",
    hydratedRune,
  ),
  "Svelte stores": svelte(
    "const hydrated = use(signal);",
    "$hydrated",
    hydratedStore,
  ),

  "Solid 1": solid({
    toHtml: ["solid-js/dist/server.js", "solid-js/web/dist/server.js"],
    start: ["solid-js/dist/dev.js", "solid-js/web/dist/dev.js"],
  }),
  "Solid 2": solid({
    toHtml: [
      "solid-js-2/dist/server.dev.js",
      "@solidjs/web/dist/server.dev.js",
    ],
    start: ["solid-js-2/dist/solid.dev.js", "@solidjs/web/dist/web.dev.js"],
  }),

  Angular: {
    async toHtml(signal) {
      const html = await renderApplication(
        (context) =>
          bootstrapApplication(
            angularApp(signal),
            {
              providers: [
                provideServerRendering(),
                provideZonelessChangeDetection(),
                provideClientHydration(),
              ],
            },
            context,
          ),
        { document: "<html><body><app-root></app-root></body></html>" },
      );
      return /<body>(.*)<\/body>/s.exec(html)![1]!;
    },
    async start(createSignal, root, isFromServer) {
      const signal = createSignal();
      if (isFromServer) document.body.prepend(document.createComment("nghm"));
      else root.innerHTML = "<app-root></app-root>";
      const app = await bootstrapApplication(angularApp(signal), {
        providers: [
          provideZonelessChangeDetection(),
          ...(isFromServer ? [provideClientHydration()] : []),
        ],
      });
      stops.push(() => app.destroy());
    },
  },
};

function svelte(
  script: string,
  condition: string,
  use: typeof hydratedRune | typeof hydratedStore,
): Framework {
  const source = `<script>let { signal, use } = $props(); ${script}</script><main>{#if ${condition}}<p>${PAGE}</p>{:else}<i>${PLACEHOLDER}</i>{/if}</main>`;
  const load = (generate: "server" | "client", internals: object) => {
    const { code } = compile(source, { generate, dev: true, name: "App" }).js;
    const body = code
      .replace(/^import .*$/gm, "")
      .replace("export default App;", "")
      .replace("export default ", "");
    return new Function("$", `${body}\nreturn App;`)(internals);
  };
  return {
    toHtml: (signal) =>
      svelteToString(load("server", svelteServer), { props: { signal, use } })
        .body,
    start(createSignal, target, isFromServer) {
      const signal = createSignal();
      const app = (isFromServer ? hydrateSvelte : mount)(
        load("client", svelteClient),
        { target, props: { signal, use } },
      );
      stops.push(() => unmount(app));
    },
  };
}

/** What the compiler of Solid 1 and of Solid 2 makes of one app, for a server and a browser. */
function solid(
  builds: Record<"toHtml" | "start", [string, string]>,
): Framework {
  const load = async (place: "toHtml" | "start") => {
    const [core, web] = builds[place].map((path) =>
      realpathSync(join(process.cwd(), "node_modules", path)),
    ) as [string, string];
    // Without the stand-ins from the other place.
    for (const id of ["solid-js", "solid-js-2"]) vi.doUnmock(id);
    vi.resetModules();
    // Solid warns when it is loaded twice, and here it is one for each place.
    Reflect.deleteProperty(globalThis, "Solid$$");
    const solidJs = await import(/* @vite-ignore */ core);
    // The adapter asks for the first one, and `@solidjs/web` gets the second one.
    vi.doMock("solid-js", () => solidJs);
    vi.doMock("solid-js-2", () => solidJs);
    const { useHydrated } = await import("../src/adapters/frameworks/solid");
    const helpers = await import(/* @vite-ignore */ web);
    return { ...helpers, Show: solidJs.Show, useHydrated };
  };
  return {
    async toHtml(signal) {
      const $ = await load("toHtml");
      const show = (tag: string, text: string) =>
        $.ssr([`<${tag}`, `>${text}</${tag}>`], $.ssrHydrationKey());
      return $.renderToString(() => {
        const hydrated = $.useHydrated(signal);
        const key = $.ssrHydrationKey();
        const content = $.createComponent($.Show, {
          get when() {
            return hydrated();
          },
          get fallback() {
            return show("i", PLACEHOLDER);
          },
          get children() {
            return show("p", PAGE);
          },
        });
        return $.ssr(["<main", ">", "</main>"], key, $.escape(content));
      });
    },
    async start(createSignal, root, isFromServer) {
      const $ = await load("start");
      const signal = createSignal();
      const main = $.template("<main>");
      const page = $.template(`<p>${PAGE}`);
      const placeholder = $.template(`<i>${PLACEHOLDER}`);
      vi.stubGlobal("_$HY", { events: [], completed: new WeakSet(), r: {} });
      const App = () => {
        const hydrated = $.useHydrated(signal);
        const element = $.getNextElement(main);
        $.insert(
          element,
          $.createComponent($.Show, {
            get when() {
              return hydrated();
            },
            get fallback() {
              return $.getNextElement(placeholder);
            },
            get children() {
              return $.getNextElement(page);
            },
          }),
        );
        return element;
      };
      stops.push((isFromServer ? $.hydrate : $.render)(App, root));
    },
  };
}

const attach = (options: object) => {
  const source = createMockSource({ count: 0 });
  return toHydrationSignal(
    persistSource(source, { name: "k", onError() {}, ...options }),
  )!;
};
let answer: () => void = () => {};
/** Answers when `answer` is called, so never before the page shows that it waits. */
const slowStorage = () =>
  createJSONStorage<{ count: number }>(() => ({
    getItem: () => new Promise((resolve) => (answer = () => resolve(null))),
    setItem: async () => {},
    removeItem: async () => {},
  }));

/** The three ways a store is on a server. The last one is also the store in the browser. */
const stores: Record<string, () => HydrationSignal> = {
  "no storage": () => attach({ storage: undefined }),
  skipHydration: () => attach({ storage: slowStorage(), skipHydration: true }),
  "a storage that answers later": () => attach({ storage: slowStorage() }),
};

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));

const complaints: string[] = [];
beforeEach(() => {
  complaints.length = 0;
  for (const kind of ["warn", "error"] as const)
    vi.spyOn(console, kind).mockImplementation((...args) => {
      complaints.push(args.join(" "));
    });
});
afterEach(async () => {
  vi.unstubAllGlobals();
  for (const stop of stops.splice(0)) await stop();
  document.body.innerHTML = "";
});

const renderOnServer = async (
  { toHtml }: Framework,
  createSignal: () => HydrationSignal,
) => {
  for (const name of ["document", "window", "localStorage"])
    vi.stubGlobal(name, undefined);
  try {
    return await toHtml(createSignal());
  } finally {
    vi.unstubAllGlobals();
  }
};

/** What was on the page, one after another. */
const watch = (root: HTMLElement) => {
  const textOf = () =>
    Array.from(root.querySelectorAll("p, i"), (one) => one.textContent).join(
      " and ",
    );
  const texts = [textOf()];
  const look = () => {
    const text = textOf();
    if (text !== texts.at(-1)) texts.push(text);
  };
  const observer = new MutationObserver(look);
  observer.observe(root, {
    subtree: true,
    childList: true,
    characterData: true,
  });
  stops.push(() => observer.disconnect());
  return texts;
};

describe.each(Object.entries(frameworks))("%s", (name, framework) => {
  it.each(Object.entries(stores))(
    "renders the page on a server with %s",
    async (row, createSignal) => {
      const html = await renderOnServer(framework, createSignal);
      // Preact has no value of its own for a server, see its adapter.
      const waits = name === "Preact" && row !== "no storage";
      expect(html.includes(`>${PAGE}</p>`)).toBe(!waits);
      expect(html.includes(PLACEHOLDER)).toBe(waits);
      expect(complaints).toEqual([]);
    },
  );

  it("takes over the page in the browser, and waits then", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    root.innerHTML = await renderOnServer(framework, stores["no storage"]!);
    const texts = watch(root);
    await framework.start(stores["a storage that answers later"]!, root, true);
    await until(() => texts.includes(PLACEHOLDER));
    answer();
    await until(() => texts.at(-1) === PAGE);
    await settle();
    expect(texts.filter(Boolean)).toEqual([PAGE, PLACEHOLDER, PAGE]);
    expect(complaints).toEqual([]);
  });

  it("waits from the start in an app without a server", async () => {
    const root = document.createElement("div");
    document.body.append(root);
    const texts = watch(root);
    await framework.start(stores["a storage that answers later"]!, root, false);
    await until(() => texts.includes(PLACEHOLDER));
    answer();
    await until(() => texts.at(-1) === PAGE);
    await settle();
    expect(texts.filter(Boolean)).toEqual([PLACEHOLDER, PAGE]);
    expect(complaints).toEqual([]);
  });
});
