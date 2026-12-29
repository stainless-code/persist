import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import {
  createPersistRegistry,
  createStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";
import type {
  PersistableSource,
  PersistApi,
  PersistOptions,
  StateStorage,
} from "./persist-core";

// Several parts of one store, or stores that follow each other. Each of them switches by
// itself. `tests-dom/one-by-one.test.ts` has the common ways, with real stores.

interface State {
  notes: string[];
  cart: string[];
  theme: string;
}
const empty = (): State => ({ notes: [], cart: [], theme: "light" });
const settle = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const world = globalThis as { window?: unknown };
const before = world.window;
let memory: MemoryStorage;
let opened: PersistApi<any, any>[];

beforeEach(() => {
  memory = new MemoryStorage();
  opened = [];
  world.window = new EventTarget();
});
afterEach(() => {
  for (const api of opened) api.destroy();
  world.window = before;
});

const saved = (name: string) =>
  JSON.parse(memory.getItem(name) ?? "null")?.state;
const save = (name: string, state: Partial<State>) =>
  memory.setItem(name, JSON.stringify({ state, version: 0, timestamp: 1 }));

const slow = (ms = 10): StateStorage => ({
  async getItem(name) {
    await settle(ms);
    return memory.getItem(name);
  },
  async setItem(name, raw) {
    await settle(ms);
    memory.setItem(name, raw);
  },
  async removeItem(name) {
    await settle(ms);
    memory.removeItem(name);
  },
});

/** Its state is a new object each time, as with MobX. */
const copies = (source: PersistableSource<State>) => ({
  ...source,
  getState: () => structuredClone(source.getState()),
});

/** Saves one field of `source` under `<field>:A`. */
const open = (
  source: PersistableSource<State>,
  field: keyof State,
  options: Partial<PersistOptions<State, any>> & {
    backend?: StateStorage;
  } = {},
) => {
  const { backend = memory, ...rest } = options;
  const errors: string[] = [];
  const api = persistSource<State, Partial<State>>(source, {
    name: `${field}:A`,
    partialize: (state) => ({ [field]: state[field] }),
    storage: createStorage<Partial<State>>(() => backend, jsonCodec()),
    onError: (error) => errors.push((error as Error).message),
    ...rest,
  });
  opened.push(api);
  const seen: boolean[] = [];
  api.onHydrate(() => seen.push(api.hasHydrated()));
  api.onFinishHydration(() => seen.push(api.hasHydrated()));
  return { api, errors, seen };
};
const change = (source: PersistableSource<State>, fields: Partial<State>) =>
  source.setState((state) => ({ ...state, ...fields }));

describe("a part that the `reset` of another one has emptied", () => {
  it("is loaded again, and tells it", async () => {
    save("theme:A", { theme: "dark" });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const theme = open(source, "theme");
    await settle();
    theme.seen.length = 0;
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    // Whoever draws it must not take the empty one for what is saved.
    expect(theme.api.hasHydrated()).toBe(false);
    expect(theme.seen).toEqual([false]);
    await settle();
    expect(source.getState().theme).toBe("dark");
    expect(theme.api.hasHydrated()).toBe(true);
    expect(theme.seen).toEqual([false, false, true]);
    expect(saved("theme:A")).toEqual({ theme: "dark" });
  });

  it("isn’t loaded for the last user while others still switch", async () => {
    save("cart:A", { cart: ["by A"] });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const theme = open(source, "theme", { backend: slow(20) });
    const cart = open(source, "cart");
    await settle(30);
    const carts: string[][] = [];
    source.subscribe(() => carts.push(source.getState().cart));
    const last = theme.api.switchTo("theme:B", () => {});
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle(10);
    // There is time in between, but `theme` isn't done.
    expect(cart.api.hasHydrated()).toBe(false);
    await cart.api.switchTo("cart:B", () => {});
    await last;
    await settle();
    expect(carts.flat()).toEqual([]);
    expect(cart.api.hasHydrated()).toBe(true);
  });

  it("stays as it is after `destroy`, and when its own switch fails", async () => {
    for (const isDestroyed of [true, false]) {
      memory.clear();
      save("cart:A", { cart: ["by A"] });
      const source = createMockSource(empty());
      const notes = open(source, "notes");
      const cart = open(source, "cart");
      await settle();
      await notes.api.switchTo("notes:B", () => source.setState(empty));
      if (isDestroyed) cart.api.destroy();
      else {
        const failing = cart.api.switchTo("cart:B", () => {
          throw new Error("no way");
        });
        expect(failing).rejects.toThrow("no way");
      }
      await settle();
      expect(source.getState().cart).toEqual([]);
      expect(cart.api.hasHydrated()).toBe(false);
      expect(saved("cart:A")).toEqual({ cart: ["by A"] });
    }
  });

  it("keeps what was typed before its first load was over", async () => {
    save("cart:A", { cart: ["old"] });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const cart = open(source, "cart", {
      backend: slow(),
      merge: (stored: any, now) => ({
        ...now,
        cart: [...stored.cart, ...now.cart],
      }),
    });
    change(source, { cart: ["typed"] });
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await cart.api.switchTo("cart:B", () => {});
    await settle(50);
    expect(saved("cart:A")).toEqual({ cart: ["old", "typed"] });
    expect(source.getState().cart).toEqual([]);
  });

  it("isn’t in the way when it can’t be saved, also when `onError` throws", async () => {
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const thrown: unknown[] = [];
    // Such an error has to come out somewhere, as an unhandled rejection.
    const { reject } = Promise;
    Promise.reject = ((error: unknown) => {
      thrown.push(error);
      return new Promise(() => {});
    }) as typeof reject;
    const cart = open(source, "cart", {
      throttleMs: 1000,
      backend: {
        getItem: () => null,
        setItem() {
          throw new Error("full");
        },
        removeItem() {},
      },
      onError(error) {
        throw error;
      },
    });
    await settle();
    change(source, { cart: ["by A"] });
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle();
    Promise.reject = reject;
    expect(notes.api.hasHydrated()).toBe(true);
    expect(cart.api.getOptions().name).toBe("cart:A");
    expect(String(thrown[0])).toContain("full");
  });
});

describe("a part that no `reset` of another one touches", () => {
  it("tries a save that has failed again before the `reset`, but not before the load", async () => {
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const { errors } = open(source, "cart", {
      backend: {
        getItem: () => null,
        setItem() {
          throw new Error("full");
        },
        removeItem() {},
      },
    });
    await settle();
    change(source, { cart: ["by A"] });
    expect(errors).toEqual(["full"]);
    await notes.api.switchTo("notes:B", () => change(source, { notes: [] }));
    expect(errors).toEqual(["full", "full"]);
  });

  it("isn’t loaded again", async () => {
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    let reads = 0;
    const cart = open(source, "cart", {
      backend: { ...slow(1), getItem: () => (reads++, null) },
    });
    await settle();
    change(source, { cart: ["by A"] });
    await cart.api.flush();
    reads = 0;
    await notes.api.switchTo("notes:B", () => change(source, { notes: [] }));
    await settle();
    expect(cart.api.hasHydrated()).toBe(true);
    expect(cart.seen.length).toBeLessThan(3);
    expect(reads).toBe(0);
  });

  it("may follow what comes back, and isn’t switched again for it", async () => {
    save("theme:A", { theme: "dark" });
    const source = createMockSource(empty());
    const other = createMockSource(empty());
    const theme = open(source, "theme");
    source.subscribe(() => {
      const { theme: now } = source.getState();
      if (other.getState().theme !== now) change(other, { theme: now });
    });
    const all = open(other, "notes", { partialize: undefined });
    await settle();
    await all.api.switchTo("notes:B", () => {
      other.setState(empty);
      source.setState(empty);
    });
    await settle();
    expect(theme.api.hasHydrated()).toBe(true);
    expect(theme.errors).toEqual([]);
    expect(all.api.hasHydrated()).toBe(true);
    expect(other.getState().theme).toBe("dark");
  });

  it("may be the same part for two, though none of them has switched", async () => {
    save("one", { theme: "dark" });
    save("two", { theme: "blue" });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const one = open(source, "theme", { name: "one" });
    const two = open(source, "theme", { name: "two" });
    await settle();
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle();
    for (const { api, errors } of [one, two]) {
      expect(api.hasHydrated()).toBe(true);
      expect(errors).toEqual([]);
    }
  });

  it("isn’t loaded for the first time by that", async () => {
    save("cart:A", { cart: ["by A"] });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const cart = open(source, "cart", { skipHydration: true });
    await settle();
    change(source, { cart: ["not yet"] });
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle();
    expect(source.getState().cart).toEqual([]);
    await cart.api.rehydrate();
    expect(source.getState().cart).toEqual(["by A"]);
  });

  it("stays cleared when it only follows a load", async () => {
    for (const isAll of [false, true]) {
      memory.clear();
      save("notes:B", { notes: ["by B"] });
      const registry = createPersistRegistry();
      const source = createMockSource(empty());
      const other = createMockSource(empty());
      source.subscribe(() => change(other, { notes: source.getState().notes }));
      const notes = open(source, "notes");
      const all = open(other, "notes", { name: "all", registry });
      await settle();
      change(other, { notes: ["old"] });
      if (isAll) await registry.clearAll();
      else await all.api.clearStorage();
      await notes.api.switchTo("notes:B", () => source.setState(empty));
      await settle();
      // By contract, this brings the entry back only after `clearStorage`.
      if (isAll) change(other, { theme: "not saved" });
      await settle();
      await all.api.switchTo("all of B", () => other.setState(empty));
      expect(memory.getItem("all")).toBeNull();
    }
  });

  it("stays cleared when it follows another one a moment later, and something else changes then", async () => {
    const registry = createPersistRegistry();
    const source = createMockSource(empty());
    const other = createMockSource(empty());
    const notes = open(source, "notes", { registry });
    const cart = open(other, "cart", { registry });
    await settle();
    source.subscribe(() => {
      const { notes: now } = source.getState();
      if (now.length === 0) return;
      queueMicrotask(() => change(other, { cart: ["old", ...now] }));
    });
    change(other, { cart: ["old"] });
    change(source, { notes: ["last"] });
    await Promise.all([
      registry.clearAll(),
      notes.api.switchTo("notes:B", () => source.setState(empty)),
    ]);
    await settle();
    change(other, { theme: "not saved" });
    await settle();
    await cart.api.switchTo("cart:B", () => other.setState(empty));
    await settle();
    expect(memory.getItem("cart:A")).toBeNull();
  });

  it("stays cleared when it changes while `clearAll` runs", async () => {
    const registry = createPersistRegistry();
    const source = createMockSource(empty());
    const cart = open(source, "cart", { registry, backend: slow() });
    const notes = open(source, "notes", { registry });
    await settle(30);
    change(source, { cart: ["secret"] });
    await cart.api.flush();
    const clearing = registry.clearAll();
    // As an answer of the app to something that is cleared.
    change(source, { cart: ["secret", "more"] });
    await Promise.all([
      cart.api.switchTo("cart:B", () => source.setState(empty)),
      notes.api.switchTo("notes:B", () => source.setState(empty)),
      clearing,
    ]);
    await settle(40);
    expect(memory.getItem("cart:A")).toBeNull();
  });

  it("stays cleared when it changes and switches before a slow `clearAll` is done", async () => {
    const registry = createPersistRegistry();
    const source = createMockSource(empty());
    const cart = open(source, "cart", {
      registry,
      throttleMs: 1000,
      backend: { ...slow(20), getItem: () => null },
    });
    await settle();
    change(source, { cart: ["secret"] });
    await cart.api.flush();
    const clearing = registry.clearAll();
    await settle();
    // Another store of the app answers what is gone.
    change(source, { cart: ["secret", "more"] });
    await settle();
    await cart.api.switchTo("cart:B", () => source.setState(empty));
    await clearing;
    await settle(40);
    expect(memory.getItem("cart:A")).toBeNull();
  });

  it("stays cleared when it changes with the switch, while another one is still removed", async () => {
    const registry = createPersistRegistry();
    const source = createMockSource(empty());
    const cart = open(source, "cart", { registry });
    open(source, "notes", { registry, backend: slow(20) });
    await settle(40);
    change(source, { cart: ["secret"] });
    const clearing = registry.clearAll();
    await settle();
    change(source, { cart: ["secret", "more"] });
    await cart.api.switchTo("cart:B", () => change(source, { cart: [] }));
    await clearing;
    expect(memory.getItem("cart:A")).toBeNull();
  });

  it("stays cleared when it only follows a load without a switch", async () => {
    const registry = createPersistRegistry();
    const source = createMockSource(empty());
    const other = createMockSource(empty());
    const notes = open(source, "notes");
    open(other, "cart", { registry });
    await settle();
    source.subscribe(() => change(other, { cart: source.getState().notes }));
    change(other, { cart: ["old"] });
    await registry.clearAll();
    await settle();
    save("notes:A", { notes: ["from another tab"] });
    await notes.api.rehydrate();
    await settle();
    change(other, { theme: "not saved" });
    await settle();
    expect(memory.getItem("cart:A")).toBeNull();
  });
});

describe("several rounds", () => {
  it("load the next user again when a later `reset` empties them, with what is on its way", async () => {
    const source = createMockSource(empty());
    const backend = slow(5);
    const notes = open(source, "notes", { backend });
    const cart = open(source, "cart", { backend });
    const reset = () => source.setState(empty);
    await settle(20);
    for (const user of ["B", "C", "B"]) {
      await notes.api.switchTo(`notes:${user}`, reset);
      const { notes: now } = source.getState();
      change(source, { notes: [...now, `${user}1`] });
      await cart.api.switchTo(`cart:${user}`, reset);
      expect(source.getState().notes).toEqual([...now, `${user}1`]);
      change(source, { notes: [...now, `${user}1`, `${user}2`] });
      change(source, { cart: [user] });
      await Promise.all([notes.api.flush(), cart.api.flush()]);
    }
    expect(saved("notes:B")).toEqual({ notes: ["B1", "B2", "B1", "B2"] });
    expect(saved("notes:C")).toEqual({ notes: ["C1", "C2"] });
    expect(saved("cart:B")).toEqual({ cart: ["B"] });
    expect(saved("cart:C")).toEqual({ cart: ["C"] });
  });

  it("show nobody the state of the last one, also in a storage that answers later", async () => {
    const source = createMockSource(empty());
    const backend = slow(5);
    const notes = open(source, "notes", { backend });
    const cart = open(source, "cart", { backend });
    const reset = () => source.setState(empty);
    await settle(20);
    change(source, { notes: ["by A"], cart: ["by A"] });
    for (const user of ["B", "C"]) {
      let isIn = false;
      const stop = source.subscribe(() => {
        const { notes: now } = source.getState();
        if (isIn && now.length > 0) expect(now).toEqual([user]);
      });
      await notes.api.switchTo(`notes:${user}`, reset);
      isIn = true;
      expect(source.getState().notes).toEqual([]);
      change(source, { notes: [user] });
      await settle(10);
      await cart.api.switchTo(`cart:${user}`, reset);
      expect(source.getState().cart).toEqual([]);
      change(source, { cart: [user] });
      stop.unsubscribe();
    }
    await Promise.all([notes.api.flush(), cart.api.flush()]);
    for (const user of ["A", "B", "C"]) {
      const mark = user === "A" ? "by A" : user;
      expect(saved(`notes:${user}`)).toEqual({ notes: [mark] });
      expect(saved(`cart:${user}`)).toEqual({ cart: [mark] });
    }
  });

  it("start anew: a second `reset` that does nothing brings nobody back", async () => {
    const source = createMockSource(empty());
    const backend = slow(5);
    const notes = open(source, "notes", { backend });
    const cart = open(source, "cart", { backend });
    await settle(20);
    for (const user of ["B", "C"]) {
      await notes.api.switchTo(`notes:${user}`, () => source.setState(empty));
      await cart.api.switchTo(`cart:${user}`, () => {});
      expect(source.getState().cart).toEqual([]);
      change(source, { cart: [user] });
      await cart.api.flush();
    }
    expect(saved("cart:B")).toEqual({ cart: ["B"] });
    expect(saved("cart:C")).toEqual({ cart: ["C"] });
  });

  it("take what is on its way, when the storage doesn’t have it yet", async () => {
    // It reads at once, and writes later.
    const backend: StateStorage = {
      ...slow(10),
      async getItem(name) {
        const raw = memory.getItem(name);
        await settle(1);
        return raw;
      },
    };
    const source = createMockSource(empty());
    const notes = open(source, "notes", { backend });
    const cart = open(source, "cart", { backend });
    const reset = () => source.setState(empty);
    await settle();
    await notes.api.switchTo("notes:B", reset);
    change(source, { notes: ["by B"] });
    await cart.api.switchTo("cart:B", reset);
    expect(source.getState().notes).toEqual(["by B"]);
  });

  it("save nothing over the entry while it is loaded again", async () => {
    save("cart:A", { cart: ["by A"] });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const cart = open(source, "cart", { backend: slow() });
    await settle(30);
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle(3);
    // The app fills the empty one, as it does at each start.
    change(source, { cart: ["welcome"] });
    await cart.api.switchTo("cart:B", () => source.setState(empty));
    await settle(40);
    expect(saved("cart:A")).toEqual({ cart: ["by A"] });
  });

  it("aren’t mixed up when one has to switch again because of a forgotten instance", async () => {
    const source = createMockSource(empty());
    const reset = () => source.setState(empty);
    const notes = open(source, "notes");
    const cart = open(source, "cart");
    const forgotten = open(source, "cart", { name: "forgotten" });
    await settle();
    change(source, { cart: ["by A"] });
    await notes.api.switchTo("notes:B", reset);
    await cart.api.switchTo("cart:B", () => {});
    await settle();
    expect(forgotten.errors.join()).toContain("same part of the store");
    change(source, { cart: ["by B"] });
    await notes.api.switchTo("notes:C", reset);
    await cart.api.switchTo("cart:C", () => {});
    expect(source.getState().cart).toEqual([]);
    expect(saved("cart:B")).toEqual({ cart: ["by B"] });
  });

  it("wait for each other when there is a slow one in between", async () => {
    save("cart:A", { cart: ["by A"] });
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const theme = open(source, "theme", { backend: slow(20) });
    const cart = open(source, "cart");
    await settle(30);
    // The first one empties all of them, and the others rely on it.
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await theme.api.switchTo("theme:B", () => {});
    await cart.api.switchTo("cart:B", () => {});
    expect(source.getState()).toEqual(empty());
    expect(cart.api.hasHydrated()).toBe(true);
  });
});

describe("a `reset` that comes when the last user is back already", () => {
  const start = async (
    make: (source: PersistableSource<State>) => PersistableSource<State> = (
      source,
    ) => source,
    first = empty,
  ) => {
    save("cart:A", { cart: ["by A"] });
    save("cart:B", { cart: ["by B"] });
    const source = make(createMockSource(empty()));
    const notes = open(source, "notes");
    const cart = open(source, "cart");
    await settle();
    await notes.api.switchTo("notes:B", () => source.setState(first));
    // The app does something else first.
    await settle();
    expect(source.getState().cart).toEqual(["by A"]);
    return { source, cart };
  };

  it("may do nothing, since the other one had emptied both", async () => {
    for (const make of [undefined, copies]) {
      for (const isChanged of [false, true]) {
        const { source, cart } = await start(make);
        if (isChanged) change(source, { cart: ["by A", "more"] });
        change(source, { notes: ["by B"] });
        await cart.api.switchTo("cart:B", () => {});
        expect(source.getState()).toMatchObject({
          cart: ["by B"],
          notes: ["by B"],
        });
        expect(saved("cart:A")).toEqual({
          cart: isChanged ? ["by A", "more"] : ["by A"],
        });
        await cart.api.switchTo("cart:C", () => change(source, { cart: [] }));
        expect(source.getState().cart).toEqual([]);
        for (const api of opened) api.destroy();
        memory.clear();
      }
    }
  });

  it("may do nothing, too, when that part was empty already, and somebody has typed since", async () => {
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const theme = open(source, "theme");
    const cart = open(source, "cart");
    await settle();
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle();
    change(source, { cart: ["by A"] });
    // This one leaves the cart alone, so it says nothing about it.
    await theme.api.switchTo("theme:B", () => change(source, { theme: "" }));
    await cart.api.switchTo("cart:B", () => {});
    expect(source.getState().cart).toEqual([]);
    expect(saved("cart:A")).toEqual({ cart: ["by A"] });
  });

  it("may do nothing in the next round, too", async () => {
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const cart = open(source, "cart");
    await settle();
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    change(source, { notes: ["by B"] });
    await cart.api.switchTo("cart:B", () => change(source, { cart: [] }));
    change(source, { notes: [] });
    await cart.api.switchTo("cart:C", () => source.setState(empty));
    await notes.api.switchTo("notes:C", () => {});
    expect(source.getState().notes).toEqual([]);
  });

  it("may do nothing in an atom with a list, too", async () => {
    const atom = createMockSource<string[]>([]);
    const source = createMockSource(empty());
    const notes = open(source, "notes");
    const list = persistSource(atom, {
      name: "list:A",
      merge: (stored) => stored as string[],
      storage: createStorage<string[]>(() => memory, jsonCodec()),
    });
    opened.push(list);
    await settle();
    atom.setState(() => ["by A"]);
    await notes.api.switchTo("notes:B", () => {
      source.setState(empty);
      atom.setState(() => []);
    });
    await settle();
    expect(atom.getState()).toEqual(["by A"]);
    await list.switchTo("list:B", () => {});
    expect(atom.getState()).toEqual([]);
    expect(saved("list:A")).toEqual(["by A"]);
  });

  it("may set the same as that, in a store that tells it apart", async () => {
    const { source, cart } = await start();
    await cart.api.switchTo("cart:B", () => change(source, { cart: ["by A"] }));
    expect(source.getState().cart).toEqual(["by B"]);
  });

  it("may set the same as that after a change", async () => {
    const { source, cart } = await start(copies);
    change(source, { cart: ["by A", "more"] });
    await cart.api.switchTo("cart:B", () => change(source, { cart: ["by A"] }));
    expect(source.getState().cart).toEqual(["by B"]);
    expect(saved("cart:A")).toEqual({ cart: ["by A", "more"] });
  });

  it("may do nothing when that is what the other one had left, or nothing was saved", async () => {
    for (const isSaved of [true, false]) {
      memory.clear();
      if (isSaved) save("cart:A", { cart: [] });
      const source = copies(createMockSource(empty()));
      const other = createMockSource(empty());
      const notes = open(other, "notes");
      const cart = open(source, "cart");
      await settle();
      // The cart follows the other store: empty at first, and full after its load.
      let cartOfB = ["follows"];
      other.subscribe(() => {
        cartOfB = other.getState().notes.length > 0 ? ["follows"] : [];
        change(source, { cart: cartOfB });
      });
      save("notes:B", { notes: ["by B"] });
      change(other, { notes: ["by A"] });
      await settle();
      if (isSaved) save("cart:A", { cart: [] });
      else memory.removeItem("cart:A");
      await notes.api.switchTo("notes:B", () => other.setState(empty));
      await settle();
      await cart.api.switchTo("cart:B", () =>
        change(source, { cart: isSaved ? [] : cartOfB }),
      );
      expect(cart.api.hasHydrated()).toBe(true);
    }
  });

  it("isn’t held against a later switch when it came during the load", async () => {
    save("cart:A", { cart: ["same"] });
    save("cart:B", { cart: ["same"] });
    const source = copies(createMockSource(empty()));
    const notes = open(source, "notes");
    const cart = open(source, "cart", { backend: slow(10) });
    await settle(30);
    await notes.api.switchTo("notes:B", () => source.setState(empty));
    await settle(3); // The last user is being loaded again.
    await cart.api.switchTo("cart:B", () => source.setState(empty));
    await settle(20);
    await cart.api.switchTo("cart:C", () => change(source, { cart: ["same"] }));
    expect(cart.api.hasHydrated()).toBe(true);
  });
});

describe("a call that leaves a place", () => {
  /** An effect of Vue, MobX or signals around it would run again with each change. */
  const watchReads = () => {
    const inner = createMockSource(empty());
    let isInCall = false;
    const reads: string[] = [];
    const source: PersistableSource<State> = {
      ...inner,
      getState() {
        if (isInCall) reads.push(String(new Error("read").stack));
        return inner.getState();
      },
    };
    const inCall = <T>(call: () => T): T => {
      isInCall = true;
      try {
        return call();
      } finally {
        isInCall = false;
      }
    };
    return { inCall, reads, source };
  };
  const leave: Record<string, (api: PersistApi<any, any>) => unknown> = {
    switchTo: (api) => api.switchTo("next", () => {}),
    setOptions: (api) => api.setOptions({ name: "next" }),
  };

  it("doesn’t read what was typed before the first load was over", async () => {
    save("cart:A", { cart: ["old"] });
    const { inCall, reads, source } = watchReads();
    const { api } = open(source, "cart", {
      backend: slow(),
      merge: (stored: any, now) => ({
        ...now,
        cart: [...stored.cart, ...now.cart],
      }),
    });
    change(source, { cart: ["typed"] });
    void inCall(() => leave.switchTo!(api));
    await settle(50);
    expect(saved("cart:A")).toEqual({ cart: ["old", "typed"] });
    expect(reads).toEqual([]);
  });

  it("doesn’t read what couldn’t be saved, or removed", async () => {
    for (const isRemoval of [false, true]) {
      memory.clear();
      let isFull = false;
      const fail = () => {
        if (isFull) throw new Error("full");
      };
      const { inCall, reads, source } = watchReads();
      const { api } = open(source, "cart", {
        skipPersist: isRemoval
          ? ({ cart }: Partial<State>) => cart!.length === 0
          : undefined,
        backend: {
          getItem: (name) => memory.getItem(name),
          setItem(name, raw) {
            fail();
            memory.setItem(name, raw);
          },
          removeItem(name) {
            fail();
            memory.removeItem(name);
          },
        },
      });
      await settle();
      change(source, { cart: ["first"] });
      isFull = true;
      change(source, { cart: isRemoval ? [] : ["last"] });
      expect(api.getSaveStatus()).toBe("failed");
      isFull = false;
      void inCall(() => leave.switchTo!(api));
      await settle();
      expect(saved("cart:A")).toEqual(
        isRemoval ? undefined : { cart: ["last"] },
      );
      expect(reads).toEqual([]);
    }
  });

  it("tries once more with all of it, not with what `retryWrite` made of it", async () => {
    for (const isNewer of [false, true]) {
      memory.clear();
      let isFull = true;
      const source = createMockSource(empty());
      const { api } = open(source, "cart", {
        backend: {
          getItem: (name) => memory.getItem(name),
          setItem(name, raw) {
            if (isFull) throw new Error("full");
            memory.setItem(name, raw);
          },
          removeItem: (name) => memory.removeItem(name),
        },
        retryWrite: async ({ state, errorCount }) => {
          await settle(1);
          return errorCount < 3 ? { cart: state.cart.slice(0, 1) } : undefined;
        },
      });
      await settle();
      change(source, { cart: ["one", "two"] });
      await settle(20);
      // Another change, whose save is still being tried again.
      if (isNewer) change(source, { cart: ["one", "two", "three"] });
      isFull = false;
      await api.switchTo("next", () => source.setState(empty));
      await settle(20);
      expect(saved("cart:A")).toEqual({
        cart: isNewer ? ["one", "two", "three"] : ["one", "two"],
      });
    }
  });

  it("saves in the way of now, if `partialize` has changed meanwhile", async () => {
    for (const go of Object.values(leave)) {
      memory.clear();
      const source = createMockSource(empty());
      const { api } = open(source, "cart", { throttleMs: 1000 });
      await settle();
      change(source, { cart: ["typed"], theme: "dark" });
      api.setOptions({
        partialize: ({ cart, theme }) => ({ cart, theme }),
      });
      void go(api);
      await settle();
      expect(saved("cart:A")).toEqual({ cart: ["typed"], theme: "dark" });
    }
  });

  it("keeps a copy of what waits, if the store changes its lists in place", async () => {
    for (const go of Object.values(leave)) {
      memory.clear();
      const state = empty();
      const source = createMockSource(state);
      const { api } = open(
        { ...source, toPlain: (slice) => structuredClone(slice) },
        "cart",
        { throttleMs: 1000 },
      );
      await settle();
      state.cart.push("by A");
      source.setState((now) => now);
      void go(api);
      state.cart.length = 0;
      await settle();
      expect(saved("cart:A")).toEqual({ cart: ["by A"] });
    }
  });
});
