import { describe, expect, it } from "bun:test";

import "fake-indexeddb/auto";
import { createStore as createTanStackStore } from "@tanstack/store";
import { createStore as createIdbStore } from "idb-keyval";
import { atom, createStore as createJotaiStore } from "jotai";
import { observable, runInAction } from "mobx";
import { createPinia, defineStore } from "pinia";
import { createStore as createReduxStore } from "redux";
import { proxy } from "valtio/vanilla";
import { createStore as createZustandStore } from "zustand/vanilla";

import { createEncryptedStorage } from "../adapters/backends/encrypted";
import { idbStateStorage } from "../adapters/backends/idb";
import { persistAtom } from "../adapters/sources/jotai";
import { persistObservable } from "../adapters/sources/mobx";
import { persistStore as persistPinia } from "../adapters/sources/pinia";
import {
  persistableReducer,
  persistStore as persistRedux,
} from "../adapters/sources/redux";
import { persistStore as persistTanStack } from "../adapters/sources/tanstack-store";
import { persistProxy } from "../adapters/sources/valtio";
import { persistStore as persistZustand } from "../adapters/sources/zustand";
import { MemoryStorage } from "../testing/memory-storage";
import { createStorage, identityCodec, jsonCodec } from "./persist-core";
import type {
  CrossTabEventTarget,
  CrossTabStorageEvent,
  PersistApi,
  PersistOptions,
  PersistStorage,
  StateStorage,
  StorageValue,
} from "./persist-core";

interface Library {
  theme: string;
  books: { title: string; tags: string[] }[];
  isOpen: number;
}
type Part = Partial<Library>;
type Options = PersistOptions<Library, Part>;

interface Tab {
  read: () => Library;
  set: (patch: Part) => void;
  persist: (options: Options) => PersistApi<Library, Part>;
}

const start = (): Library => ({ theme: "light", books: [], isOpen: 0 });

const stores: Record<string, () => Tab> = {
  zustand: () => {
    const store = createZustandStore<Library>(start);
    return {
      read: store.getState,
      set: (patch) => store.setState(patch),
      persist: (options) => persistZustand(store, options),
    };
  },
  redux: () => {
    const store = createReduxStore(
      persistableReducer<Library, { type: string; patch?: Part }>(
        (state = start(), { patch }) => ({ ...state, ...patch }),
      ),
    );
    return {
      read: store.getState,
      set: (patch) => store.dispatch({ type: "set", patch }),
      persist: (options) => persistRedux(store as never, options),
    };
  },
  pinia: () => {
    const store = defineStore("library", { state: start })(createPinia());
    return {
      read: () => store.$state,
      // In place, as a component would do it.
      set: ({ books, ...rest }) => {
        Object.assign(store, rest);
        if (books) store.books.splice(0, store.books.length, ...books);
      },
      persist: (options) => persistPinia(store, options as never) as never,
    };
  },
  jotai: () => {
    const store = createJotaiStore();
    const library = atom(start());
    return {
      read: () => store.get(library),
      set: (patch) => store.set(library, (all) => ({ ...all, ...patch })),
      persist: (options) =>
        persistAtom<Library, Part>(store, library, {
          merge: (saved, all) => ({ ...all, ...(saved as Part) }),
          ...options,
        }),
    };
  },
  valtio: () => {
    const state = proxy(start());
    return {
      read: () => state,
      set: (patch) => void Object.assign(state, patch),
      persist: (options) => persistProxy(state, options),
    };
  },
  mobx: () => {
    const state = observable(start());
    return {
      read: () => state,
      set: (patch) => runInAction(() => void Object.assign(state, patch)),
      persist: (options) => persistObservable(state, options),
    };
  },
  "tanstack-store": () => {
    const store = createTanStackStore(start());
    return {
      read: () => store.state,
      set: (patch) => store.setState((all) => ({ ...all, ...patch })),
      persist: (options) => persistTanStack(store as never, options) as never,
    };
  },
};

/** A place that two tabs share. It counts what is written, and tells the other tab. */
interface Place {
  writes: string[];
  /** One for each tab. */
  open: () => { storage: PersistStorage<Part>; events: CrossTabEventTarget };
  read: (name: string) => Promise<StorageValue<Part> | null>;
  failNextRead: () => void;
}

const createPlace = <TRaw>(
  backend: StateStorage<TRaw>,
  make: (backend: StateStorage<TRaw>) => PersistStorage<Part> | undefined,
): Place => {
  const writes: string[] = [];
  const tabs = new Set<Set<(event: CrossTabStorageEvent) => void>>();
  let isBlind = false;
  return {
    failNextRead: () => void (isBlind = true),
    writes,
    read: async (name) => make(backend)!.getItem(name),
    open() {
      const mine = new Set<(event: CrossTabStorageEvent) => void>();
      tabs.add(mine);
      const tell = (key: string, isThere: boolean) => {
        const newValue = isThere ? "1" : null;
        setTimeout(() => {
          for (const others of tabs) {
            if (others === mine) continue;
            for (const hear of others)
              hear({ key, newValue, storageArea: null });
          }
        }, 1);
      };
      const after = (result: void | Promise<void>, end: () => void) =>
        result instanceof Promise ? result.then(end) : end();
      const storage = make({
        getItem(name) {
          const answer = backend.getItem(name);
          if (!isBlind) return answer;
          isBlind = false;
          const fail = () => {
            throw new Error("blind");
          };
          return answer instanceof Promise ? answer.then(fail) : fail();
        },
        setItem(name, raw) {
          writes.push(name);
          return after(backend.setItem(name, raw), () => tell(name, true));
        },
        removeItem(name) {
          writes.push(`remove ${name}`);
          return after(backend.removeItem(name), () => tell(name, false));
        },
      })!;
      return {
        storage,
        events: {
          addEventListener: (_, listener) => void mine.add(listener),
          removeEventListener: (_, listener) => void mine.delete(listener),
        },
      };
    },
  };
};

let databases = 0;
const places: Record<string, () => Promise<Place>> = {
  localStorage: async () =>
    createPlace(new MemoryStorage(), (backend) =>
      createStorage(() => backend, jsonCodec()),
    ),
  IndexedDB: async () =>
    createPlace<StorageValue<Part>>(
      idbStateStorage(createIdbStore(`unchanged-${++databases}`, "all")),
      (backend) => createStorage(() => backend, identityCodec()),
    ),
  "an async storage": async () => {
    const memory = new MemoryStorage();
    const later = () => new Promise((resolve) => setTimeout(resolve, 1));
    return createPlace(
      {
        getItem: (name) => later().then(() => memory.getItem(name)),
        setItem: (name, raw) => later().then(() => memory.setItem(name, raw)),
        removeItem: (name) => later().then(() => memory.removeItem(name)),
      },
      (backend) => createStorage(() => backend, jsonCodec()),
    );
  },
  "an encrypted storage": async () => {
    const algorithm = { name: "AES-GCM", length: 256 };
    const usages = ["encrypt", "decrypt"] as const;
    const key = await crypto.subtle.generateKey(algorithm, true, usages);
    return createPlace(new MemoryStorage(), (backend) =>
      createStorage(
        () => createEncryptedStorage(() => backend, { key })!,
        jsonCodec(),
      ),
    );
  },
};

/** In turns, not at once: after a stall, a single timer would be over before the others. */
const settle = async (ms = 40) => {
  for (let i = 0; i < ms; i++)
    await new Promise((resolve) => setTimeout(resolve, 1));
};
/** Looks again and again, so that a busy machine only makes it slower. */
const until = async (isDone: () => boolean | Promise<boolean>) => {
  const end = Date.now() + 4000;
  while (!(await isDone()) && Date.now() < end) await settle(1);
};
const book = (title: string) => ({ title, tags: ["new"] });

/** Both parts of one store, as a page has them. */
const createPage = async (where: keyof typeof places) => {
  const place = await places[where]!();
  const settings = await places.localStorage!();
  const apis: PersistApi<Library, Part>[] = [];
  const save = (tab: Tab, from: Place, options: Partial<Options>) => {
    const { storage, events } = from.open();
    const api = tab.persist({
      name: "books",
      storage,
      crossTab: true,
      crossTabEventTarget: events,
      onError() {},
      ...options,
    });
    apis.push(api);
    return api;
  };
  return {
    place,
    settings,
    saveBooks: (tab: Tab, options: Partial<Options> = {}) =>
      save(tab, place, {
        partialize: ({ books }) => ({ books }),
        ...options,
      }),
    saveTheme: (tab: Tab) =>
      save(tab, settings, {
        name: "settings",
        partialize: ({ theme }) => ({ theme }),
      }),
    saved: async () => (await place.read("books"))?.state.books,
    close() {
      for (const api of apis.splice(0)) api.destroy();
    },
  };
};

for (const [store, createTab] of Object.entries(stores)) {
  for (const where of Object.keys(places)) {
    describe(`${store} in ${where}`, () => {
      it.concurrent("writes a change once, however often something else changes", async () => {
        const { close, place, saveBooks, saved } = await createPage(where);
        const tab = createTab();
        const api = saveBooks(tab);
        await settle();
        tab.set({ books: [book("Emma")] });
        await settle();
        place.writes.length = 0;
        for (let isOpen = 1; isOpen <= 30; isOpen++) {
          tab.set({ isOpen });
          if (isOpen % 10 === 0) await settle(3);
        }
        await settle();
        expect(place.writes).toEqual([]);
        expect(await api.flush()).toBe(true);
        expect(api.getSaveStatus()).toBe("saved");
        tab.set({ books: [book("Emma"), book("Dune")] });
        // Pinia and Valtio tell a change a moment later.
        await settle(1);
        expect(await api.flush()).toBe(true);
        expect(await saved()).toEqual([book("Emma"), book("Dune")]);
        close();
      });

      it.concurrent("doesn’t write what it has just loaded", async () => {
        const page = await createPage(where);
        const { close, place, saveBooks, saveTheme, settings } = page;
        const first = createTab();
        saveBooks(first);
        saveTheme(first);
        await settle();
        first.set({ books: [book("Emma")], theme: "dark" });
        await settle();
        const before = await place.read("books");
        close();
        place.writes.length = settings.writes.length = 0;

        // With `maxAge`, a change renews the time after 20 ms. A visit alone doesn’t.
        const second = createTab();
        const api = saveBooks(second, { maxAge: 2000 });
        saveTheme(second);
        await settle();
        expect(second.read().theme).toBe("dark");
        expect(second.read().books).toHaveLength(1);
        expect([...place.writes, ...settings.writes]).toEqual([]);
        expect((await place.read("books"))?.timestamp).toBe(
          before?.timestamp as number,
        );
        second.set({ isOpen: 1 });
        await settle(3);
        await api.flush();
        expect((await place.read("books"))?.timestamp).toBeGreaterThan(
          before?.timestamp as number,
        );
        close();
      });

      it.concurrent("never replaces what another tab has saved because a part loads", async () => {
        const { close, saveBooks, saved, saveTheme } = await createPage(where);
        const [one, two] = [createTab(), createTab()];
        for (const tab of [one, two]) {
          saveTheme(tab);
          saveBooks(tab);
        }
        await settle();
        one.set({ books: [book("Emma")], theme: "dark" });
        one.set({ theme: "blue" });
        await settle(60);
        two.set({ theme: "green" });
        await settle(60);
        expect(await saved()).toEqual([book("Emma")]);
        for (const tab of [one, two]) {
          expect(tab.read().books).toHaveLength(1);
          expect(tab.read().theme).toBe("green");
        }
        close();
      });

      // A load that is saved again wakes the other tab, which loads and saves, and so on.
      for (const throttleMs of [undefined, 10]) {
        for (const parts of ["one part", "two parts"]) {
          const how = `${parts}${throttleMs ? " and `throttleMs`" : ""}`;
          it.concurrent(`is quiet after a change in one of two tabs, with ${how}`, async () => {
            const page = await createPage(where);
            const { close, place, saveBooks, saved, saveTheme, settings } =
              page;
            const [one, two] = [createTab(), createTab()];
            const apis: PersistApi<Library, Part>[] = [];
            for (const tab of [one, two]) {
              if (parts === "two parts") apis.push(saveTheme(tab));
              apis.push(saveBooks(tab, { throttleMs }));
            }
            const isAtRest = () =>
              apis.every(
                (api) => api.hasHydrated() && api.getSaveStatus() === "saved",
              );
            await until(isAtRest);
            const titles: string[] = [];
            for (const tab of [one, two, one, one, two]) {
              titles.push(`Book ${titles.length}`);
              tab.set({ books: titles.map(book) });
              // Saved, and loaded by the other tab.
              await until(
                () =>
                  isAtRest() &&
                  place.writes.length >= titles.length &&
                  [one, two].every(
                    (each) => each.read().books.length === titles.length,
                  ),
              );
            }
            // Nothing more may come after that.
            await settle(80);
            // The settings are there after the first change, with what the store starts with.
            expect(place.writes).toEqual(titles.map(() => "books"));
            expect(settings.writes.length).toBeLessThan(2);
            expect(await saved()).toEqual(titles.map(book));
            for (const tab of [one, two])
              expect(tab.read().books).toHaveLength(5);
            close();
          });
        }
      }

      it.concurrent("saves a change in the same moment as the start or a clear", async () => {
        const { close, saveBooks, saved } = await createPage(where);
        const old = createTab();
        saveBooks(old, { version: 1 });
        await settle();
        old.set({ books: [book("Emma")] });
        await settle();
        close();

        // The load finds nothing that it can use, so the change is all there is.
        const tab = createTab();
        const api = saveBooks(tab, { version: 2 });
        tab.set({ books: [book("Dune")] });
        await settle();
        expect(await saved()).toEqual([book("Dune")]);

        for (const books of [[], [book("Ulysses")]]) {
          void api.clearStorage();
          tab.set({ books });
          await settle();
          expect(await saved()).toEqual(books);
        }
        close();
      });

      for (const reason of ["another version", "a read that fails"]) {
        it.concurrent(`keeps the data after ${reason}, whenever another part loads`, async () => {
          // The other part, then this one, some microtasks apart, and the other way round.
          for (let steps = -4; steps <= 4; steps++) {
            // Valtio tells the load of the first part when the second one isn’t sure yet
            // whether it has changed. In doubt, it is saved.
            if (store === "valtio" && steps === 1) continue;
            const { close, place, saveBooks, saveTheme } =
              await createPage(where);
            const old = createTab();
            const version = reason === "another version" ? 1 : 2;
            saveBooks(old, { version });
            saveTheme(old);
            await settle(15);
            old.set({ books: [book("Emma")], theme: "dark" });
            await settle(15);
            close();

            if (version === 2) place.failNextRead();
            const tab = createTab();
            const parts = [
              () => saveTheme(tab),
              () => saveBooks(tab, { version: 2 }),
            ];
            if (steps < 0) parts.reverse();
            parts[0]!();
            for (let i = 0; i < Math.abs(steps); i++) await null;
            parts[1]!();
            await settle(15);
            expect(tab.read().theme).toBe("dark");
            expect(tab.read().books).toEqual([]);
            const entry = await place.read("books");
            expect(entry, `${steps}`).toMatchObject({
              version,
              state: { books: [book("Emma")] },
            });
            close();
          }
        });
      }

      it.concurrent("keeps the data of another version until something in it changes", async () => {
        const { close, place, saveBooks, saveTheme } = await createPage(where);
        const old = createTab();
        saveBooks(old, { version: 1 });
        await settle();
        old.set({ books: [book("Emma")] });
        await settle();
        close();

        const tab = createTab();
        saveBooks(tab, { version: 2 });
        saveTheme(tab);
        await settle();
        tab.set({ theme: "dark" });
        await settle();
        expect(await place.read("books")).toMatchObject({
          version: 1,
          state: { books: [book("Emma")] },
        });
        tab.set({ books: [book("Dune")] });
        await settle();
        expect(await place.read("books")).toMatchObject({
          version: 2,
          state: { books: [book("Dune")] },
        });
        close();
      });
    });
  }
}
