import { persistSource } from "@stainless-code/persist";
import type { PersistOptions } from "@stainless-code/persist";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { persistDevtools } from "../src/index";

const KEY = Symbol.for("@stainless-code/persist/inspect/1");
let element: HTMLElement;
let stop: (() => void)[] = [];

const save = <T>(initial: T, options: PersistOptions<T>) => {
  let state = initial;
  const listeners = new Set<() => void>();
  const source = {
    getState: () => state,
    setState(updater: (previous: T) => T) {
      state = updater(state);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return { unsubscribe: () => listeners.delete(listener) };
    },
  };
  const api = persistSource(source, { onError() {}, ...options });
  stop.push(() => api.destroy());
  return { source, api, listeners };
};
const draw = (devtoolsOpen = true) =>
  persistDevtools().render(element, { theme: "light", devtoolsOpen });

const page = () => element.firstElementChild?.shadowRoot;
const all = (selector: string) => [
  ...(page()?.querySelectorAll<HTMLElement>(selector) ?? []),
];
const text = (selector: string) =>
  all(selector).map((node) => node.textContent?.replaceAll(/\s+/gu, " "));
const answer = () => text(".answer")[0]?.replace(/^.*\? /u, "");
const press = (label: string) =>
  all("button, label")
    .find((node) => node.textContent?.includes(label))!
    .click();
const see = (check: () => void) => vi.waitFor(check, { timeout: 2000 });

beforeEach(() => {
  vi.stubEnv("NODE_ENV", "development");
  localStorage.clear();
  element = document.createElement("div");
  document.body.append(element);
});
afterEach(() => {
  if (page()) press("works");
  draw(false);
  for (const end of stop) end();
  stop = [];
  element.remove();
  const hub = (globalThis as { [key: symbol]: any })[KEY];
  hub.log.length = 0;
  vi.unstubAllEnvs();
});

it("shows a store by itself, and whether it survives a reload", async () => {
  draw();
  await see(() => expect(text(".nobody")[0]).toContain("No saved stores"));
  const { source } = save({ count: 1 }, { name: "cart" });
  await see(() => expect(answer()).toBe("Nothing to lose yet."));
  source.setState(() => ({ count: 2 }));
  await see(() => expect(answer()).toBe("Yes."));
  expect(text(".row")).toEqual(["cartSurvives a reload"]);
});

it("changes a value in the app", async () => {
  const { source } = save(
    { item: { count: 1 }, isGift: false },
    { name: "cart" },
  );
  draw();
  await see(() => expect(text("button.val")).toEqual(["1", "false"]));
  press("false");
  expect(source.getState().isGift).toBe(true);
  all("button.val")[0]!.click();
  await see(() => expect(all(".leaf input")).toHaveLength(1));
  const box = all(".leaf input")[0] as HTMLInputElement;
  box.value = "7";
  box.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Enter", bubbles: true }),
  );
  expect(source.getState().item.count).toBe(7);
});

it("pretends the storage is full, and saves again afterwards", async () => {
  const { source, api } = save({ count: 1 }, { name: "cart" });
  draw();
  await see(() => expect(answer()).toBe("Nothing to lose yet."));
  source.setState(() => ({ count: 2 }));
  press("is full");
  source.setState(() => ({ count: 3 }));
  await see(() => expect(answer()).toBe("No."));
  expect(text(".top p")[0]).toContain("the storage is full");
  expect(text(".leaf.off")[0]).toContain("23not saved");
  expect(localStorage.getItem("cart")).toContain('"count":2');

  // A store that comes later meets the same storage.
  const late = save({ a: 1 }, { name: "late" });
  await vi.waitFor(() => expect(late.api.hasHydrated()).toBe(true));
  late.source.setState(() => ({ a: 2 }));
  expect(late.api.getSaveStatus()).toBe("failed");

  press("works");
  expect(api.getSaveStatus()).toBe("saved");
  expect(localStorage.getItem("cart")).toContain('"count":3');
  expect(localStorage.getItem("late")).toContain('"a":2');
  await see(() => expect(answer()).toBe("Yes."));
});

it("deletes, and brings back", async () => {
  const { source } = save({ count: 1 }, { name: "cart" });
  source.setState(() => ({ count: 2 }));
  draw();
  await vi.waitFor(() => expect(localStorage.getItem("cart")).toBeTruthy());
  await see(() => expect(answer()).toBe("Yes."));
  const before = localStorage.getItem("cart");
  press("Delete");
  await see(() => expect(answer()).toBe("No."));
  expect(localStorage.getItem("cart")).toBeNull();
  press("Undo");
  await see(() => expect(answer()).toBe("Yes."));
  expect(localStorage.getItem("cart")).toBe(before);
});

it("tells what is wrong with what is saved", async () => {
  localStorage.setItem("broken", "{{{");
  localStorage.setItem("old", '{"state":{"a":2},"version":1}');
  save({ a: 1 }, { name: "broken" });
  save({ a: 1 }, { name: "old", version: 2 });
  const { source } = save({ at: new Date(0) }, { name: "date" });
  save({ a: 1 }, { name: "asleep", skipHydration: true });
  draw();
  await see(() => expect(text(".row")).toHaveLength(4));
  source.setState(() => ({ at: new Date(1) }));
  await see(() =>
    expect(text(".row")).toEqual([
      "brokenCan’t be read",
      "oldAnother version",
      "date“at” comes back as text",
      "asleepNot loaded yet",
    ]),
  );
});

it("lets go of the stores when it is closed", async () => {
  const { listeners } = save({ count: 1 }, { name: "cart" });
  const before = listeners.size;
  draw();
  await see(() => expect(listeners.size).toBe(before + 1));
  draw(false);
  await see(() => expect(listeners.size).toBe(before));
});
