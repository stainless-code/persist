import {
  createStorage,
  jsonCodec,
  persistSource,
} from "@stainless-code/persist";
import type { PersistOptions, StateStorage } from "@stainless-code/persist";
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
  if (all("label").length > 0) press("works");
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
  // It shows up when the entry is really gone, a moment after the answer.
  await see(() => press("Undo"));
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

const settle = (time = 20) => new Promise((done) => setTimeout(done, time));
const entry = (state: unknown, more = {}) =>
  JSON.stringify({ state, version: 0, timestamp: Date.now(), ...more });

it("doesn’t bring back an entry over a newer one, nor for a store that left", async () => {
  const { source, api } = save({ count: 1 }, { name: "cart" });
  await settle();
  source.setState(() => ({ count: 2 }));
  draw();
  await see(() => expect(answer()).toBe("Yes."));
  press("Delete");
  await see(() => expect(all(".toast")).toHaveLength(1));
  const undo = all(".toast button")[0]!;
  source.setState(() => ({ count: 99 }));
  undo.click();
  await settle(100);
  expect(localStorage.getItem("cart")).toContain("99");
  expect(all(".toast")).toHaveLength(0);

  press("Delete");
  await see(() => expect(all(".toast")).toHaveLength(1));
  const other = all(".toast button")[0]!;
  api.destroy();
  other.click();
  await settle();
  expect(localStorage.getItem("cart")).toBeNull();
});

it("loads a store that was created while the storage was blocked", async () => {
  save({ a: 1 }, { name: "first" });
  draw();
  await see(() => expect(all(".row")).toHaveLength(1));
  localStorage.setItem("cart", entry({ items: ["a", "b"], note: "" }));
  press("is blocked");
  const { source } = save(
    { items: [] as string[], note: "" },
    { name: "cart" },
  );
  await settle();
  source.setState((state) => ({ ...state, note: "hi" }));
  press("works");
  await settle();
  source.setState((state) => ({ ...state, note: "there" }));
  expect(source.getState()).toEqual({ items: ["a", "b"], note: "there" });
  expect(localStorage.getItem("cart")).toContain('["a","b"]');
});

it("saves what a `retryWrite` was still trying to", async () => {
  const { source } = save(
    { count: 1 },
    {
      name: "cart",
      retryWrite: async () => {
        await settle(30);
        return undefined;
      },
    },
  );
  await settle();
  draw();
  await see(() => expect(all(".row")).toHaveLength(1));
  press("is full");
  source.setState(() => ({ count: 2 }));
  press("works");
  await settle(80);
  expect(localStorage.getItem("cart")).toContain('"count":2');
});

it("lets a `retryWrite` that shrinks its state come to an end", async () => {
  let calls = 0;
  const { source } = save(
    { list: [] as number[] },
    {
      name: "cart",
      retryWrite: ({ state }) => {
        calls++;
        return { list: state.list.slice(1) };
      },
    },
  );
  await settle();
  draw();
  await see(() => expect(all(".row")).toHaveLength(1));
  press("is full");
  source.setState(() => ({ list: [1, 2, 3] }));
  await settle(50);
  expect(calls).toBeLessThan(40);
});

it("cancels an edit with Escape, also when the box loses the focus then", async () => {
  const { source } = save({ name: "Ann" }, { name: "cart" });
  draw();
  await see(() => expect(all("button.val")).toHaveLength(1));
  all("button.val")[0]!.click();
  await see(() => expect(all(".leaf input")).toHaveLength(1));
  const box = all(".leaf input")[0] as HTMLInputElement;
  box.value = "Bob";
  box.dispatchEvent(
    new KeyboardEvent("keydown", { key: "Escape", bubbles: true }),
  );
  box.dispatchEvent(new FocusEvent("blur"));
  await settle();
  expect(source.getState()).toEqual({ name: "Ann" });
});

it("changes neither another list item nor a value that nobody typed in", async () => {
  const { source } = save(
    {
      items: [
        { id: "a", count: 1 },
        { id: "b", count: 1 },
      ],
      at: 1,
    },
    { name: "cart" },
  );
  draw();
  const edit = async (which: number) => {
    await see(() => expect(all("button.val").length).toBeGreaterThan(which));
    all("button.val")[which]!.click();
    await see(() => expect(all(".leaf input")).toHaveLength(1));
    return all(".leaf input")[0] as HTMLInputElement;
  };
  const box = await edit(1);
  source.setState(({ items, at }) => ({ items: items.slice(1), at }));
  box.value = "9";
  box.dispatchEvent(new FocusEvent("blur"));
  expect(source.getState().items).toEqual([{ id: "b", count: 1 }]);

  await settle(100);
  const clock = await edit(2);
  source.setState((state) => ({ ...state, at: 50 }));
  clock.dispatchEvent(new FocusEvent("blur"));
  expect(source.getState().at).toBe(50);
});

it("never wakes a codec that isn’t ready", async () => {
  localStorage.setItem("vault", "SECRET");
  const storage = createStorage<{ a: number }>(
    () => localStorage,
    {
      encode: () => "x",
      decode: () => {
        throw new Error("no key yet");
      },
    },
    { clearCorruptOnFailure: true },
  );
  save({ a: 1 }, { name: "vault", storage, skipHydration: true });
  draw();
  await see(() => expect(text(".row")).toEqual(["vaultNot loaded yet"]));
  expect(localStorage.getItem("vault")).toBe("SECRET");
});

it("says what a reload would really bring back", async () => {
  interface Prefs {
    user?: string;
    theme: string;
    list: number[];
  }
  const start: Prefs = { user: "guest", theme: "light", list: [] };
  const check = async (
    name: string,
    next: Partial<Prefs>,
    options: Partial<PersistOptions<Prefs>>,
  ) => {
    const { source } = save<Prefs>({ ...start }, { name, ...options });
    await settle();
    source.setState((state) => ({ ...state, ...next }));
    const again = save<Prefs>({ ...start }, { name, ...options });
    await settle();
    const isSame =
      JSON.stringify(again.source.getState()) ===
      JSON.stringify(source.getState());
    again.api.destroy();
    return isSame;
  };
  const cases = {
    plain: await check("plain", { theme: "dark" }, {}),
    default: await check("default", { user: undefined }, {}),
    shorter: await check(
      "shorter",
      { list: [1, 2, 3] },
      { partialize: (state) => ({ ...state, list: state.list.slice(-1) }) },
    ),
    ignored: await check(
      "ignored",
      { theme: "dark" },
      { merge: (_, current) => current },
    ),
  };
  expect(cases).toEqual({
    plain: true,
    default: false,
    shorter: false,
    ignored: false,
  });
  draw();
  await see(() =>
    expect(text(".row")).toEqual([
      "plainSurvives a reload",
      "default1 value comes back different",
      "shorter3 values come back different",
      "ignored1 value comes back different",
    ]),
  );
});

it("sees another `buster`, and a `migrate` that fails", async () => {
  localStorage.setItem("old", entry({ a: 5 }));
  save({ a: 1 }, { name: "bust", buster: "new" });
  save(
    { a: 1 },
    {
      name: "old",
      version: 2,
      migrate: () => {
        throw new Error("bad step");
      },
    },
  );
  await settle();
  localStorage.setItem("bust", entry({ a: 1 }, { buster: "old" }));
  draw();
  await see(() =>
    expect(text(".row")).toEqual([
      "bustAnother buster",
      "oldCouldn’t be migrated",
    ]),
  );
});

it("shows the others when one state throws", async () => {
  const bad = save<Record<string, unknown>>({ a: 1 }, { name: "bad" });
  const good = save({ a: 1 }, { name: "good" });
  await settle();
  draw();
  await see(() => expect(all(".row")).toHaveLength(2));
  bad.api.setOptions({ partialize: () => ({}) });
  bad.source.setState(() => ({
    get boom() {
      throw new Error("boom");
    },
  }));
  good.source.setState(() => ({ a: 2 }));
  await see(() =>
    expect(text(".row")).toEqual([
      "badCan’t be shown",
      "goodSurvives a reload",
    ]),
  );
});

it("tells two storages apart, and a Delete that didn’t work", async () => {
  const make = (more: Partial<StateStorage<any>> = {}) => {
    const map = new Map<string, any>();
    return {
      getItem: (name: string) => map.get(name) ?? null,
      setItem: (name: string, value: unknown) => void map.set(name, value),
      removeItem: (name: string) => void map.delete(name),
      ...more,
    };
  };
  const removeItem = () => Promise.reject(new Error("denied"));
  const one = save({ a: 1 }, { name: "same", storage: make({ removeItem }) });
  const two = save({ a: 1 }, { name: "same", storage: make() });
  await settle();
  one.source.setState(() => ({ a: 2 }));
  two.source.setState(() => ({ a: 2 }));
  draw();
  await see(() => expect(text(".row")).toHaveLength(2));
  all(".row")[0]!.click();
  await settle();
  press("Delete");
  await see(() => expect(text(".log")[0]).toContain("couldn’t be deleted"));
  expect(all(".toast")).toHaveLength(0);
});

it("stops when the shell closes it", async () => {
  const { listeners } = save({ a: 1 }, { name: "cart" });
  const before = listeners.size;
  const plugin = persistDevtools();
  plugin.render(element, { theme: "light", devtoolsOpen: true });
  await see(() => expect(listeners.size).toBe(before + 1));
  plugin.destroy();
  await see(() => expect(listeners.size).toBe(before));
  expect(page()).toBeUndefined();
});

it("drops an Undo that something has overtaken", async () => {
  const run = async (
    name: string,
    meanwhile: (saved: ReturnType<typeof save<{ a: number }>>) => void,
  ) => {
    const map = new Map<string, string>();
    let isSlow = false;
    const backend: StateStorage = {
      getItem: async (key) => {
        const value = map.get(key) ?? null;
        if (isSlow) await settle(60);
        return value;
      },
      setItem: async (key, value) => void map.set(key, value),
      removeItem: async (key) => void map.delete(key),
    };
    const storage = createStorage<{ a: number }>(() => backend, jsonCodec());
    const saved = save({ a: 1 }, { name, storage });
    await settle();
    saved.source.setState(() => ({ a: 2 }));
    draw();
    await see(() => expect(answer()).toBe("Yes."));
    press("Delete");
    await see(() => expect(all(".toast")).toHaveLength(1));
    isSlow = true;
    all(".toast button")[0]!.click();
    await settle(10);
    meanwhile(saved);
    await settle(150);
    saved.api.destroy();
    await see(() => expect(all(".nobody")).toHaveLength(1));
    return map.get(name);
  };
  expect(await run("undone", () => {})).toContain('"a":2');
  expect(
    await run("saved", ({ source }) => source.setState(() => ({ a: 3 }))),
  ).toContain('"a":3');
  expect(await run("left", ({ api }) => api.destroy())).toBeUndefined();
  const other = new Map<string, unknown>();
  expect(
    await run("moved", ({ api }) =>
      api.setOptions({
        storage: {
          getItem: () => null,
          setItem: (key, value) => void other.set(key, value),
          removeItem: () => {},
        },
      }),
    ),
  ).toBeUndefined();
  expect(other.size).toBe(0);
});

it("deletes nothing while it looks, whatever the storage does", async () => {
  const slow = new Map<string, string>();
  const backends: Record<string, StateStorage> = {
    quick: localStorage,
    slow: {
      getItem: async (key) => {
        await settle(5);
        return slow.get(key) ?? null;
      },
      setItem: async (key, value) => void slow.set(key, value),
      removeItem: async (key) => {
        await settle(80);
        slow.delete(key);
      },
    },
  };
  const options = { clearCorruptOnFailure: true };
  for (const [name, backend] of Object.entries(backends)) {
    const storage = createStorage<{ a: number }>(
      () => backend,
      jsonCodec(),
      options,
    );
    save({ a: 1 }, { name, storage });
  }
  await settle(30);
  localStorage.setItem("quick", "{{{");
  slow.set("slow", "{{{");
  draw();
  await see(() =>
    expect(text(".row")).toEqual(["quickCan’t be read", "slowCan’t be read"]),
  );
  await settle(200);
  expect(localStorage.getItem("quick")).toBe("{{{");
  expect(slow.get("slow")).toBe("{{{");

  // The next load of the app still does it.
  const storage = createStorage(() => localStorage, jsonCodec(), options);
  save({ a: 1 }, { name: "quick", storage: storage as never });
  await settle(30);
  expect(localStorage.getItem("quick")).toBeNull();
});

it("saves a change of a store that has loaded after all", async () => {
  save({ a: 1 }, { name: "first" });
  draw();
  await see(() => expect(all(".row")).toHaveLength(1));
  localStorage.setItem("cart", entry({ count: 9 }));
  press("is blocked");
  const { api, source } = save({ count: 0 }, { name: "cart" });
  await settle();
  press("is full");
  await api.rehydrate();
  expect(source.getState().count).toBe(9);
  source.setState(() => ({ count: 10 }));
  press("works");
  await settle();
  expect(source.getState().count).toBe(10);
  expect(localStorage.getItem("cart")).toContain('"count":10');
});

it("says that this tab is older than what another one has saved", async () => {
  const { source } = save({ a: 1 }, { name: "cart", version: 1 });
  await settle();
  source.setState(() => ({ a: 2 }));
  localStorage.setItem("cart", entry({ b: 3 }, { version: 2 }));
  window.dispatchEvent(new StorageEvent("storage", { key: "cart" }));
  draw();
  await see(() => expect(text(".row")).toEqual(["cartAn old tab"]));
  expect(answer()).toBe("No.");
  const back = all("button").find(
    (node) => node.textContent === "Go back to saved",
  );
  expect((back as HTMLButtonElement).disabled).toBe(true);
  press("Delete");
  await see(() => expect(all(".toast")).toHaveLength(1));
  expect(text(".row")).toEqual(["cartAn old tab"]);
  all(".toast button")[0]!.click();
  await settle();
  press("is full");
  source.setState(() => ({ a: 3 }));
  press("works");
  await settle();
  expect(localStorage.getItem("cart")).toContain('"b":3');
});

it("follows a store to another name", async () => {
  save({ open: true }, { name: "menu" });
  const { source, api } = save({ count: 1 }, { name: "cart:guest" });
  source.setState(() => ({ count: 2 }));
  localStorage.setItem("cart:ada", '{"state":{"count":7},"version":0}');
  draw();
  await see(() => expect(all(".row")).toHaveLength(2));
  press("cart:guest");
  await see(() => expect(text(".top .name")).toEqual(["cart:guest"]));
  api.setOptions({ name: "cart:ada" });
  await api.rehydrate();
  await see(() =>
    expect(text(".row")).toEqual([
      "menuNothing to save yet",
      "cart:adaSurvives a reload",
    ]),
  );
  expect(text(".top .name")).toEqual(["cart:ada"]);
  // Also when another store takes the old name.
  save({ count: 9 }, { name: "cart:guest" });
  await see(() => expect(all(".row")).toHaveLength(3));
  expect(text(".top .name")).toEqual(["cart:ada"]);
});

it("follows a store to the next user, and shows when emptying it failed", async () => {
  save({ open: true }, { name: "menu" });
  const { source, api } = save({ count: 1 }, { name: "cart:ada" });
  source.setState(() => ({ count: 2 }));
  localStorage.setItem("cart:bea", '{"state":{"count":7},"version":0}');
  draw();
  await see(() => expect(all(".row")).toHaveLength(2));
  press("cart:ada");
  await see(() => expect(text(".top .name")).toEqual(["cart:ada"]));
  await api.switchTo("cart:bea", () => source.setState(() => ({ count: 0 })));
  await see(() => expect(text(".top .name")).toEqual(["cart:bea"]));
  expect(source.getState()).toEqual({ count: 7 });
  await see(() => expect(answer()).toBe("Yes."));
  const failed = api.switchTo("cart:cleo", () => {
    throw new Error("no way");
  });
  await expect(failed).rejects.toThrow("no way");
  await see(() => expect(text(".top .name")).toEqual(["cart:cleo"]));
  expect(page()?.textContent).toContain("no way");
});

it("shows a save for the last name under that name", async () => {
  let isFull = true;
  const { source, api } = save(
    { count: 1 },
    {
      name: "cart:guest",
      storage: createStorage(
        () => ({
          getItem: (name) => localStorage.getItem(name),
          async setItem(name, value) {
            if (isFull && name === "cart:guest") throw new Error("full");
            localStorage.setItem(name, value);
          },
          removeItem: (name) => localStorage.removeItem(name),
        }),
        jsonCodec(),
      ),
      retryWrite: async ({ state }) => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return state;
      },
    },
  );
  await vi.waitFor(() => expect(api.hasHydrated()).toBe(true));
  source.setState(() => ({ count: 2 }));
  // It is tried again already when the next name comes, and saves something too.
  await Promise.resolve();
  api.setOptions({ name: "cart:ada" });
  source.setState(() => ({ count: 3 }));
  await api.flush();
  isFull = false;
  const { log } = (globalThis as { [key: symbol]: any })[KEY];
  await vi.waitFor(() =>
    expect(log.at(-1)).toMatchObject({ name: "cart:guest", what: "saved" }),
  );
});
