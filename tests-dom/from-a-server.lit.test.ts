import type { LitElement as LitElementType } from "lit";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { HydrationController } from "../src/adapters/frameworks/lit";
import type { HydrationSignal } from "../src/core/hydration";
import { toHydrationSignal } from "../src/core/hydration";
import { createJSONStorage, persistSource } from "../src/core/persist-core";
import { createMockSource } from "../src/testing/mock-source";

// Apart from the other frameworks, as Lit has to be the one that its server package takes.
// What lets an element take over a page has to be there before Lit is.
await import("@lit-labs/ssr-client/lit-element-hydrate-support.js");
const { html, LitElement } = await import("lit");
// The server package replaces this method in the class that both places share here.
const { createRenderRoot } = LitElement.prototype as unknown as {
  createRenderRoot: () => ShadowRoot;
};
const { render } = await import("@lit-labs/ssr");
Object.assign(LitElement.prototype, { createRenderRoot });
const { collectResult } = await import("@lit-labs/ssr/lib/render-result.js");

const attach = (options: object) =>
  toHydrationSignal(
    persistSource(createMockSource({ count: 0 }), {
      name: "k",
      onError() {},
      ...options,
    }),
  );
const slowStorage = () =>
  createJSONStorage<{ count: number }>(() => ({
    getItem: () => new Promise((resolve) => setTimeout(resolve, 20, null)),
    setItem: async () => {},
    removeItem: async () => {},
  }));

let signal: HydrationSignal | null = null;
/** What each render was about. */
let renders: string[] = [];

class CartPanel extends LitElement {
  #hydration = new HydrationController(this, signal);
  override render() {
    const { hydrated } = this.#hydration;
    renders.push(hydrated ? "page" : "placeholder");
    return hydrated ? html`<p>page</p>` : html`<i>placeholder</i>`;
  }
}
customElements.define("cart-panel", CartPanel);

const settle = () => new Promise((resolve) => setTimeout(resolve, 60));
const textOf = (element: Element) => element.shadowRoot!.textContent;

const complaints: string[] = [];
beforeEach(() => {
  renders = [];
  complaints.length = 0;
  for (const kind of ["warn", "error"] as const)
    vi.spyOn(console, kind).mockImplementation((...args) => {
      const text = args.join(" ");
      if (!text.includes("Lit is in dev mode")) complaints.push(text);
    });
});
afterEach(() => {
  document.body.innerHTML = "";
});

async function renderOnServer(options: () => object) {
  for (const name of ["document", "window", "localStorage"])
    vi.stubGlobal(name, undefined);
  try {
    signal = attach(options());
    return await collectResult(render(html`<cart-panel></cart-panel>`));
  } finally {
    vi.unstubAllGlobals();
  }
}

it.each([
  ["no storage", () => ({ storage: undefined })],
  ["skipHydration", () => ({ storage: slowStorage(), skipHydration: true })],
  ["a storage that answers later", () => ({ storage: slowStorage() })],
])("renders the page on a server with %s", async (_, options) => {
  const text = await renderOnServer(options);
  expect(text).toContain("<p>page</p>");
  expect(text).not.toContain("placeholder");
});

it("takes over the page in the browser, and waits then", async () => {
  const sent = await renderOnServer(() => ({ storage: undefined }));
  renders = [];
  signal = attach({ storage: slowStorage() });
  const root = document.createElement("div");
  // The browser makes the shadow root when it reads the page, and then the element starts.
  // jsdom doesn't know that, so it is made here before the element is in the document.
  const parts = /<template[^>]*>(.*)<\/template>/s.exec(sent)!;
  const element = document.implementation
    .createHTMLDocument()
    .createElement("cart-panel");
  element.attachShadow({ mode: "open" }).innerHTML = parts[1]!;
  const page = element.shadowRoot!.querySelector("p");
  document.body.append(root);
  root.append(element);
  customElements.upgrade(element);

  await (element as LitElementType).updateComplete;
  expect(renders[0]).toBe("page");
  // The same element as the server has sent, and not a second one next to it.
  expect(element.shadowRoot!.querySelectorAll("p")).toHaveLength(1);
  expect(element.shadowRoot!.querySelector("p")).toBe(page);
  await settle();
  expect(renders).toEqual(["page", "placeholder", "page"]);
  expect(textOf(element)).toBe("page");
  expect(complaints).toEqual([]);
});

it("waits from the start in an app without a server", async () => {
  signal = attach({ storage: slowStorage() });
  const element = document.createElement("cart-panel") as LitElementType;
  document.body.append(element);
  await element.updateComplete;
  expect(textOf(element)).toBe("placeholder");
  await settle();
  expect(renders[0]).toBe("placeholder");
  expect(renders.at(-1)).toBe("page");
  expect(textOf(element)).toBe("page");
  expect(complaints).toEqual([]);
});
