import { readFileSync } from "node:fs";
import { join } from "node:path";

import { configureStore, createSlice } from "@reduxjs/toolkit";
import { Store } from "@tanstack/store";
import { atom, createStore as createJotaiStore } from "jotai/vanilla";
import { observable, runInAction, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy, snapshot } from "valtio/vanilla";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { createEncryptedStorage } from "../src/adapters/backends/encrypted";
import { persistAtom } from "../src/adapters/sources/jotai";
import { persistObservable } from "../src/adapters/sources/mobx";
import { persistStore as persistPinia } from "../src/adapters/sources/pinia";
import {
  persistableReducer,
  persistStore as persistRedux,
} from "../src/adapters/sources/redux";
import { persistStore as persistTanStack } from "../src/adapters/sources/tanstack-store";
import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import { createPersistRegistry, createStorage, jsonCodec } from "../src/core";
import type { PersistApi, PersistOptions, StateStorage } from "../src/core";
import { until } from "../src/testing/until";

// Runs the code of the guide, word for word, with each store. A page that loads runs it anew.

const guide = readFileSync(
  join(import.meta.dirname, "../apps/docs/content/guides/several-users.mdx"),
  "utf8",
);
/** The example with this text in it, without what only TypeScript needs. */
const example = (text: string): string => {
  const [code, ...others] = [...guide.matchAll(/^```tsx?.*\n([^]*?)^```$/gm)]
    .map(([, block]) => block!)
    .filter((block) => block.includes(text));
  expect(others).toEqual([]);
  return code!
    .replaceAll(/^import .*\n/gm, "")
    .replaceAll(/^export /gm, "")
    .replaceAll(": Promise<void> | undefined", "")
    .replaceAll(" as string[]", "");
};

interface State {
  items: string[];
  theme: string;
}
const empty = (): State => ({ items: [], theme: "light" });
type Options = PersistOptions<any, any>;
interface Handle {
  state: State;
  setState: (update: (state: State) => Partial<State>) => void;
  persist: (options: Options) => PersistApi<any, any>;
}
/** What the examples do with a TanStack Store, for the other ones. */
const handle = (
  read: () => State,
  change: (fields: Partial<State>) => void,
  persist: Handle["persist"],
): Handle => ({
  get state() {
    return read();
  },
  setState: (update) => change(update(read())),
  persist,
});

const STORES: Record<string, () => Handle> = {
  "TanStack Store": () => {
    const store = new Store(empty());
    return handle(
      () => store.state,
      (fields) => store.setState((all) => ({ ...all, ...fields })),
      (options) => persistTanStack(store, options),
    );
  },
  Zustand: () => {
    const store = createStore(empty);
    return handle(
      store.getState,
      (fields) => store.setState(fields),
      (options) => persistZustand(store, options),
    );
  },
  Jotai: () => {
    const store = createJotaiStore();
    const state = atom(empty());
    return handle(
      () => store.get(state),
      (fields) => store.set(state, (all) => ({ ...all, ...fields })),
      (options) =>
        persistAtom(store as never, state, {
          merge: (stored: any, all: any) => ({ ...all, ...stored }),
          ...options,
        }),
    );
  },
  Redux: () => {
    const slice = createSlice({
      name: "all",
      initialState: empty,
      reducers: {
        change: (state, { payload }: { payload: Partial<State> }) =>
          void Object.assign(state, payload),
      },
    });
    const store = configureStore({
      reducer: persistableReducer(slice.reducer),
    });
    return handle(
      () => store.getState() as State,
      (fields) => store.dispatch(slice.actions.change(fields)),
      (options) => persistRedux(store as never, options),
    );
  },
  MobX: () => {
    const state = observable(empty());
    return handle(
      () => toJS(state),
      (fields) => runInAction(() => void Object.assign(state, fields)),
      (options) => persistObservable(state, options),
    );
  },
  Valtio: () => {
    const state = proxy(empty());
    return handle(
      () => snapshot(state) as State,
      (fields) => void Object.assign(state, fields),
      (options) => persistProxy(state, options),
    );
  },
  Pinia: () => {
    const store = defineStore("all", { state: empty })(createPinia());
    return handle(
      () => JSON.parse(JSON.stringify(store.$state)),
      (fields) => void Object.assign(store.$state, fields),
      (options) => persistPinia(store, options),
    );
  },
};

const settle = (ms = 10) => new Promise((resolve) => setTimeout(resolve, ms));
/** Answers later, one after the other, as IndexedDB does. */
const slow = (): StateStorage => {
  let last: Promise<unknown> = Promise.resolve();
  const later = <T,>(work: () => T): Promise<T> => {
    const mine = last.then(() => settle(2)).then(work);
    last = mine.catch(() => {});
    return mine;
  };
  return {
    getItem: (name) => later(() => localStorage.getItem(name)),
    setItem: (name, raw) => later(() => localStorage.setItem(name, raw)),
    removeItem: (name) => later(() => localStorage.removeItem(name)),
  };
};
const key = await crypto.subtle.generateKey(
  { name: "AES-GCM", length: 256 },
  false,
  ["encrypt", "decrypt"],
);
const STORAGES: Record<string, () => StateStorage> = {
  localStorage: () => localStorage,
  "a slow storage": slow,
  "an encrypted storage": () =>
    createEncryptedStorage(() => localStorage, { key })!,
};

const opened: PersistApi<any, any>[] = [];
const channels: BroadcastChannel[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const channel of channels.splice(0)) channel.close();
  for (const api of opened.splice(0)) api.destroy();
});

interface Page {
  user: string;
  cart: Handle;
  prefs: Handle;
  /** Where it has gone, and what it has said before that. */
  went: string[];
  has: (name: string) => Promise<State | undefined>;
  add: (item: string) => void;
  /** Another page comes back from memory with the back button, or it doesn't. */
  goBack: (persisted: boolean) => void;
  onLogin: () => Promise<void>;
  logout: () => Promise<void>;
}
interface PageOptions extends Partial<Options> {
  make?: () => Handle;
  backend?: StateStorage;
}
/** Loads the page of this user in a tab. The old one lives on, as in a browser. */
const load = async (
  user: string | undefined,
  {
    make = STORES.Zustand!,
    backend = localStorage,
    ...options
  }: PageOptions = {},
): Promise<Page> => {
  const [cart, prefs] = [make(), make()];
  const storage = createStorage<any>(() => backend, jsonCodec())!;
  const went: string[] = [];
  let show!: (event: { persisted: boolean }) => void;
  const scope = {
    cart,
    prefs,
    storage,
    createPersistRegistry,
    currentUser: () => user,
    location: {
      assign: (to: string) => went.push(to),
      reload: () => went.push("reload"),
    },
    addEventListener: (_: string, listener: typeof show) => (show = listener),
    BroadcastChannel: class extends BroadcastChannel {
      constructor(name: string) {
        super(name);
        channels.push(this);
      }
    },
    Store: class {
      constructor(state: Partial<State>) {
        const store = make();
        store.setState(() => state);
        return store;
      }
    },
    persistStore: (store: Handle, given: Options) => {
      const api = store.persist({ ...given, ...options });
      opened.push(api);
      return api;
    },
  };
  const code = [
    example("const registry ="),
    example("async function onLogin()"),
    example("async function clearAndGo()"),
    example("async function takeGuestCart()"),
    "return { user, onLogin, logout };",
  ].join("\n");
  const page = await new Function(
    ...Object.keys(scope),
    `return (async () => { ${code} })();`,
  )(...Object.values(scope));
  await settle();
  return {
    ...page,
    cart,
    prefs,
    went,
    has: async (name) => (await storage.getItem(name))?.state,
    add: (item) => cart.setState(({ items }) => ({ items: [...items, item] })),
    goBack: (persisted) => show({ persisted }),
  };
};

describe.each(Object.entries(STORES))("the guide with %s", (_, make) => {
  describe.each(Object.entries(STORAGES))("in %s", (_storage, open) => {
    it.each([undefined, 1000])(
      "gives each user what is theirs, with `throttleMs` %s",
      async (throttleMs) => {
        const options = { make, backend: open(), throttleMs };
        const ada = await load("ada", options);
        ada.add("ada's");
        ada.prefs.setState(() => ({ theme: "dark" }));
        await settle();
        // Also a change in the same moment as the login.
        ada.add("ada's last");
        await ada.onLogin();
        expect(ada.went).toEqual(["/"]);
        const bea = await load("bea", options);
        expect([bea.cart.state, bea.prefs.state]).toEqual([empty(), empty()]);
        bea.add("bea's");
        // The old page is still there, and an answer comes.
        ada.add("ada's answer");
        await bea.onLogin();
        await settle(20);
        const again = await load("ada", options);
        expect(again.cart.state.items).toEqual(["ada's", "ada's last"]);
        expect(again.prefs.state.theme).toBe("dark");
        expect((await again.has("app:cart:bea"))?.items).toEqual(["bea's"]);
      },
    );

    it("leaves nothing behind at a logout, whatever comes until the next page is there", async () => {
      const options = { make, backend: open() };
      const ada = await load("ada", options);
      ada.add("ada's");
      await settle();
      ada.add("ada's last");
      const left = ada.logout();
      ada.add("in the middle of it");
      await left;
      expect(ada.went).toEqual(["/login"]);
      ada.add("ada's answer");
      ada.prefs.setState(() => ({ theme: "dark" }));
      await settle(20);
      expect(await ada.has("app:cart:ada")).toBeUndefined();
      expect(await ada.has("app:prefs:ada")).toBeUndefined();
      expect((await load("ada", options)).cart.state).toEqual(empty());
    });

    it("takes a guest's cart along, once", async () => {
      const options = { make, backend: open() };
      const before = await load("ada", options);
      before.add("ada's");
      before.add("in both");
      await before.onLogin();
      const guest = await load(undefined, options);
      expect(guest.user).toBe("guest");
      guest.add("the guest's");
      guest.add("in both");
      await guest.onLogin();
      const all = ["ada's", "in both", "the guest's"];
      const ada = await load("ada", options);
      expect(ada.cart.state.items).toEqual(all);
      expect((await ada.has("app:cart:ada"))?.items).toEqual(all);
      expect(await ada.has("app:cart:guest")).toBeUndefined();
      // The next guest starts with nothing, and Bea gets nothing of it.
      expect((await load(undefined, options)).cart.state).toEqual(empty());
      expect((await load("bea", options)).cart.state).toEqual(empty());
    });
  });
});

/** Each call takes `ms`, and all of them go on at once. */
const slower = (ms: number): StateStorage => ({
  getItem: async (name) => (await settle(ms), localStorage.getItem(name)),
  setItem: async (name, raw) => (
    await settle(ms),
    localStorage.setItem(name, raw)
  ),
  removeItem: async (name) => (await settle(ms), localStorage.removeItem(name)),
});
const left = () =>
  Object.keys(localStorage).filter((name) => name.includes("ada"));

describe("a login or a second click in the middle of a logout", () => {
  it.each([0, 20, 60, 90])(
    "waits until all is removed, after %s ms",
    async (ms) => {
      for (const what of ["onLogin", "logout"] as const) {
        const page = await load("ada", { backend: slower(30) });
        page.add("ada's");
        await until(() => left().length > 0);
        const isGone: boolean[] = [];
        const push = page.went.push.bind(page.went);
        page.went.push = (to) => {
          isGone.push(left().length === 0);
          return push(to);
        };
        const first = page.logout();
        if (ms > 0) await settle(ms);
        await Promise.all([first, page[what]()]);
        expect([...page.went]).toEqual(
          what === "onLogin" ? ["/login", "/"] : ["/login"],
        );
        expect(isGone).not.toContain(false);
        await settle(60);
        expect(left()).toEqual([]);
      }
    },
  );
});

describe("another tab", () => {
  it("lets go and loads anew at a login, and saves nothing of the next user as the last one's", async () => {
    const [one, two] = [await load("ada"), await load("ada")];
    one.add("ada's");
    await one.onLogin();
    await until(() => two.went.length === 1);
    expect(two.went).toEqual(["reload"]);
    // The server says who is logged in, and that is Bea by now.
    two.add("bea's, from the server");
    await settle();
    expect((await two.has("app:cart:ada"))?.items).toEqual(["ada's"]);
  });

  it.each([undefined, 30])(
    "brings nothing back at a logout, though it changes something all the time, with `throttleMs` %s",
    async (throttleMs) => {
      for (const backend of [localStorage, slower(5)]) {
        const options = { backend, throttleMs };
        const [one, two] = [
          await load("ada", options),
          await load("ada", options),
        ];
        let count = 0;
        const busy = setInterval(() => two.add(`${count++}`), 1);
        await until(() => left().length > 0);
        await one.logout();
        await settle(80);
        clearInterval(busy);
        expect(two.went).toEqual(["reload"]);
        expect(left()).toEqual([]);
      }
    },
  );
});

it("loads a page anew that the back button brings back from memory", async () => {
  const page = await load("ada");
  page.goBack(false);
  expect([...page.went]).toEqual([]);
  page.goBack(true);
  expect([...page.went]).toEqual(["reload"]);
});

it("leaves the page at a logout, also when an entry can't be removed, and lets a login go on", async () => {
  const page = await load("ada", {
    backend: {
      getItem: () => null,
      setItem() {},
      removeItem() {
        throw new Error("blocked");
      },
    },
  });
  const logout = page.logout();
  const login = page.onLogin();
  await expect(logout).rejects.toThrow("blocked");
  await login;
  expect([...page.went]).toEqual(["/login", "/"]);
});

it("keeps the guest's cart when the user's own one can't be saved", async () => {
  const guest = await load(undefined);
  guest.add("the guest's");
  await guest.onLogin();
  const ada = await load("ada", {
    onError() {},
    backend: {
      getItem: (name) => localStorage.getItem(name),
      setItem() {
        throw new Error("full");
      },
      removeItem: (name) => localStorage.removeItem(name),
    },
  });
  expect(ada.cart.state.items).toEqual(["the guest's"]);
  expect((await ada.has("app:cart:guest"))?.items).toEqual(["the guest's"]);
});

it("puts the guest's cart next to the user's own one, also when that takes longer to load", async () => {
  const before = await load("ada");
  before.add("ada's");
  await before.onLogin();
  const guest = await load(undefined);
  guest.add("the guest's");
  await guest.onLogin();
  const ada = await load("ada", {
    backend: {
      async getItem(name) {
        if (name.endsWith(":ada")) await settle(40);
        return localStorage.getItem(name);
      },
      setItem: async (name, raw) => localStorage.setItem(name, raw),
      removeItem: async (name) => localStorage.removeItem(name),
    },
  });
  expect(ada.cart.state.items).toEqual(["ada's", "the guest's"]);
  expect(await ada.has("app:cart:guest")).toBeUndefined();
});
