import { readFileSync } from "node:fs";
import { join } from "node:path";

import { configureStore, createSlice } from "@reduxjs/toolkit";
import { Store } from "@tanstack/store";
import { cleanup, render } from "@testing-library/react";
import { atom, createStore as createJotaiStore } from "jotai/vanilla";
import { observable, runInAction, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import * as React from "react";
import { get, writable } from "svelte/store";
import { proxy, snapshot } from "valtio/vanilla";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createApp, h, ref } from "vue";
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

// Runs the code of the guide, word for word, with each store.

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
    .replaceAll(": string", "");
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
beforeEach(() => localStorage.clear());
afterEach(() => {
  cleanup();
  for (const api of opened.splice(0)) api.destroy();
});

interface App {
  cart: Handle;
  prefs: Handle;
  went: string[];
  has: (name: string) => Promise<State | undefined>;
  add: (item: string) => void;
  switchUser: (user: string) => Promise<void>;
  onLogin: () => Promise<void>;
  onGuestLogin: (user: string) => Promise<void>;
  logout: () => Promise<void>;
}
const start = async (
  make: () => Handle,
  backend: StateStorage,
  options: Partial<Options> = {},
  edit = (code: string) => code,
): Promise<App> => {
  const [cart, prefs] = [make(), make()];
  const storage = createStorage<any>(() => backend, jsonCodec())!;
  const went: string[] = [];
  const scope = {
    cart,
    prefs,
    storage,
    createPersistRegistry,
    currentUser: () => undefined,
    location: { assign: (to: string) => went.push(to) },
    persistStore: (store: Handle, given: Options) => {
      const api = store.persist({ ...given, ...options });
      opened.push(api);
      return api;
    },
  };
  const names = "switchUser, onLogin, onGuestLogin, logout";
  const code = [
    // The registry comes later in the guide, and its `attachStores` takes the place of the first.
    example("async function logout()").replace(
      "async function logout",
      `${example("let saved =").match(/^let saved.*$/m)![0]}\nasync function logout`,
    ),
    example("async function saveAll()"),
    example("async function switchUser"),
    example("async function onLogin()"),
    example("async function onGuestLogin"),
  ].join("\n");
  const api = new Function(
    ...Object.keys(scope),
    `${edit(code)}\nreturn { ${names} };`,
  )(...Object.values(scope));
  await settle();
  return {
    ...api,
    cart,
    prefs,
    went,
    has: async (name) => (await storage.getItem(name))?.state,
    add: (item) => cart.setState(({ items }) => ({ items: [...items, item] })),
  };
};

describe.each(Object.entries(STORES))("the guide with %s", (_, make) => {
  describe.each(Object.entries(STORAGES))("in %s", (_storage, open) => {
    it.each([undefined, 30])(
      "gives each user what is theirs, with `throttleMs` %s",
      async (throttleMs) => {
        const app = await start(make, open(), { throttleMs });
        await app.switchUser("ada");
        app.add("ada's");
        app.prefs.setState(() => ({ theme: "dark" }));
        await settle();
        // Also a change in the same moment as the switch.
        app.add("ada's last");
        await app.switchUser("bea");
        expect(app.cart.state).toEqual(empty());
        expect(app.prefs.state).toEqual(empty());
        app.add("bea's");
        await settle();
        // Two at once: the last one counts.
        void app.switchUser("cy");
        await app.switchUser("ada");
        expect(app.cart.state.items).toEqual(["ada's", "ada's last"]);
        expect(app.prefs.state.theme).toBe("dark");
        await app.switchUser("cy");
        expect(app.cart.state).toEqual(empty());
        expect((await app.has("app:cart:bea"))?.items).toEqual(["bea's"]);
      },
    );

    it("saves what waits before the page is loaded anew", async () => {
      const app = await start(make, open(), { throttleMs: 1000 });
      app.add("the guest's");
      await settle();
      await app.onLogin();
      expect(app.went).toEqual(["/"]);
      expect((await app.has("app:cart:guest"))?.items).toEqual(["the guest's"]);
    });

    it("keeps a guest's cart, but not for the next guest", async () => {
      const app = await start(make, open());
      await app.switchUser("ada");
      app.add("ada's");
      await settle();
      await app.switchUser("guest");
      app.add("the guest's");
      await settle();
      await app.onGuestLogin("ada");
      expect(app.cart.state.items).toEqual(["ada's", "the guest's"]);
      expect((await app.has("app:cart:ada"))?.items).toEqual([
        "ada's",
        "the guest's",
      ]);
      await app.switchUser("guest");
      expect(app.cart.state.items).toEqual([]);
    });

    it.each([true, false])(
      "leaves nothing behind at a logout, with a new page: %s",
      async (isNewPage) => {
        const app = await start(make, open(), {}, (code) =>
          isNewPage
            ? code
            : code.replace(
                'location.assign("/login")',
                'await switchUser("guest")',
              ),
        );
        await app.switchUser("ada");
        app.add("ada's");
        await settle();
        app.add("ada's last");
        await app.logout();
        await settle();
        expect(app.went).toEqual(isNewPage ? ["/login"] : []);
        expect(await app.has("app:cart:ada")).toBeUndefined();
        expect(await app.has("app:prefs:ada")).toBeUndefined();
        if (isNewPage) return;
        expect(app.cart.state).toEqual(empty());
        await app.switchUser("ada");
        expect(app.cart.state).toEqual(empty());
      },
    );
  });
});

describe("the placeholder of the guide", () => {
  /** What was on the screen, in which order. */
  const follow = (read: () => string) => {
    const seen: string[] = [];
    const look = () => {
      if (seen.at(-1) !== read()) seen.push(read());
    };
    return { seen, look };
  };
  const begin = async () => {
    const app = await start(STORES["TanStack Store"]!, slow());
    app.add("the guest's");
    await settle();
    return app;
  };
  const EXPECTED = ["the guest's", "…", "nothing", "bea's", "…", "the guest's"];
  const show = (app: App) => app.cart.state.items.join() || "nothing";

  it("shows nobody a cart that isn’t theirs, in React", async () => {
    const app = await begin();
    // As in a browser: each state is drawn, and not only the last one.
    const world = globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean };
    world.IS_REACT_ACT_ENVIRONMENT = false;
    let changeUser!: (next: string) => Promise<void>;
    let drawAgain!: () => void;
    const Cart = () => <p>{show(app)}</p>;
    const Page = () => {
      const [user, setUser] = React.useState<string | undefined>("guest");
      const [, draw] = React.useReducer((count: number) => count + 1, 0);
      drawAgain = draw;
      changeUser = async (next) => {
        setUser(undefined);
        await app.switchUser(next);
        setUser(next);
      };
      return user ? <Cart key={user} /> : <p>…</p>;
    };
    const { container } = render(<Page />);
    await settle();
    const { look, seen } = follow(() => container.textContent!);
    const timer = setInterval(look, 0);
    look();
    await changeUser("bea");
    await settle();
    app.add("bea's");
    drawAgain();
    await settle();
    await changeUser("guest");
    await settle();
    clearInterval(timer);
    world.IS_REACT_ACT_ENVIRONMENT = true;
    expect(seen).toEqual(EXPECTED);
  });

  it("does the same in Vue", async () => {
    const app = await begin();
    const user = ref<string | undefined>("guest");
    const count = ref(0);
    const root = document.createElement("div");
    const page = createApp({
      render: () => h("p", { key: count.value }, user.value ? show(app) : "…"),
    });
    page.mount(root);
    const { look, seen } = follow(() => root.textContent!);
    const timer = setInterval(look, 0);
    const changeUser = async (next: string) => {
      user.value = undefined;
      await app.switchUser(next);
      user.value = next;
      await settle();
    };
    look();
    await changeUser("bea");
    app.add("bea's");
    count.value++;
    await settle();
    await changeUser("guest");
    clearInterval(timer);
    page.unmount();
    expect(seen).toEqual(EXPECTED);
  });

  it("does the same with a Svelte store", async () => {
    const app = await begin();
    const user = writable<string | undefined>("guest");
    const { look, seen } = follow(() => (get(user) ? show(app) : "…"));
    const stop = user.subscribe(look);
    const changeUser = async (next: string) => {
      user.set(undefined);
      await app.switchUser(next);
      user.set(next);
    };
    await changeUser("bea");
    app.add("bea's");
    look();
    await changeUser("guest");
    stop();
    expect(seen).toEqual(EXPECTED);
  });
});
