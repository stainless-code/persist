import { afterEach, describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";

import { proxy } from "valtio/vanilla";
import { createStore } from "zustand/vanilla";

import { createEncryptedStorage } from "../adapters/backends/encrypted";
import { persistProxy } from "../adapters/sources/valtio";
import { persistStore } from "../adapters/sources/zustand";
import { until } from "../testing/until";
import { createJSONStorage } from "./persist-core";
import type { PersistApi, PersistOptions, StateStorage } from "./persist-core";

interface State {
  theme: string;
  notes: string[];
  /** Isn't saved. */
  menu: boolean;
}
type Saved = Pick<State, "theme" | "notes">;
const initial: State = { theme: "light", notes: [], menu: false };
const theirs: Saved = { theme: "light", notes: ["mine"] };
const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

const ends: (() => void)[] = [];
afterEach(() => {
  for (const end of ends.splice(0)) end();
});

/** Its next `failing` reads fail. */
const createDisk = (isSlow: boolean, text?: string) => {
  const items = new Map<string, string>();
  if (text !== undefined) items.set("app", text);
  const disk = {
    failing: 0,
    reads: 0,
    items,
    state: (): Saved | undefined =>
      items.has("app") ? JSON.parse(items.get("app")!).state : undefined,
    raw: undefined as unknown as StateStorage,
  };
  const answer = <T>(work: () => T): T | Promise<T> =>
    isSlow ? wait(2).then(work) : work();
  disk.raw = {
    getItem: (name) => {
      disk.reads++;
      const isFailing = disk.failing > 0 && disk.failing--;
      return answer(() => {
        if (isFailing) throw new Error("the read failed");
        return items.get(name) ?? null;
      });
    },
    setItem: (name, value) => answer(() => void items.set(name, value)),
    removeItem: (name) => answer(() => void items.delete(name)),
  };
  return disk;
};
const entry = (state: object = theirs) =>
  JSON.stringify({ state, version: 0, timestamp: Date.now() });

const open = (
  raw: StateStorage,
  options: Partial<PersistOptions<State, Saved>> = {},
) => {
  const heard: string[] = [];
  const store = createStore(() => initial);
  const api = persistStore(store, {
    name: "app",
    storage: createJSONStorage<Saved>(() => raw),
    partialize: ({ theme, notes }) => ({ theme, notes }),
    onError: (_, { phase }) => heard.push(phase),
    ...options,
  });
  ends.push(api.destroy);
  return { store, api, heard };
};

for (const isSlow of [true, false])
  for (const throttleMs of [undefined, 20])
    describe(`after a load that failed, with a storage that answers ${isSlow ? "later" : "at once"} and \`throttleMs\` ${throttleMs}`, () => {
      const start = async (failing: number, text?: string) => {
        const disk = createDisk(isSlow, text);
        disk.failing = failing;
        const tab = open(disk.raw, { throttleMs });
        await until(tab.api.hasHydrated);
        expect(tab.heard).toEqual(["hydrate"]);
        expect(disk.reads).toBe(1);
        return { disk, ...tab };
      };

      it("reads again before it saves, and what is saved wins", async () => {
        const { disk, store, api, heard } = await start(1, entry());
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState()).toEqual({ ...initial, ...theirs });
        expect(disk.state()).toEqual(theirs);
        expect(heard).toEqual(["hydrate"]);
        // From here on, all is as after any load.
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()).toEqual({ ...theirs, theme: "dark" });
      });

      it("keeps the page as it is meanwhile, whatever comes of it", async () => {
        for (const [failing, text] of [
          [1, entry()],
          [1, undefined],
          [2, entry()],
        ] as const) {
          const { disk, store, api } = await start(failing, text);
          const told: string[] = [];
          api.onHydrate(() => told.push("begins"));
          api.onFinishHydration(() => told.push("ends"));
          store.setState({ theme: "dark" });
          expect(api.hasHydrated()).toBe(true);
          const isSaved = api.flush();
          await until(() => {
            expect(api.hasHydrated()).toBe(true);
            return disk.reads === 2;
          });
          expect(await isSaved).toBe(true);
          expect(api.hasHydrated()).toBe(true);
          expect(told).toEqual([]);
          // What the app asks for itself is told as ever.
          const isLoaded = api.rehydrate();
          expect(told[0]).toBe("begins");
          await isLoaded;
          expect(told).toEqual(["begins", "ends"]);
          api.destroy();
        }
      });

      it("saves the change when nothing was there", async () => {
        const { disk, store, api } = await start(1);
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().theme).toBe("dark");
        expect(disk.state()).toEqual({ theme: "dark", notes: [] });
      });

      it("saves the change when the second read fails too, and asks no more", async () => {
        const { disk, store, api, heard } = await start(1000, entry());
        for (const theme of ["dark", "red", "blue"]) {
          store.setState({ theme });
          expect(await api.flush()).toBe(true);
          expect(disk.state()).toEqual({ theme, notes: [] });
        }
        expect(store.getState().theme).toBe("blue");
        expect(heard).toEqual(["hydrate", "hydrate"]);
        expect(disk.reads).toBe(2);
      });

      it("doesn’t read again for something that isn’t saved", async () => {
        const { disk, store, api } = await start(1, entry());
        store.setState({ menu: true });
        await api.flush();
        await wait(30);
        expect(store.getState().notes).toEqual([]);
        expect(disk.state()).toEqual(theirs);
        store.setState({ theme: "dark" });
        await api.flush();
        expect(store.getState()).toEqual({ ...initial, ...theirs, menu: true });
      });

      it("reads again for a change that came while it loaded", async () => {
        const disk = createDisk(isSlow, entry());
        disk.failing = 1;
        const { store, api } = open(disk.raw, { throttleMs });
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().notes).toEqual(["mine"]);
        expect(disk.state()).toEqual(theirs);
      });

      it("saves at once after a clear", async () => {
        const { disk, store, api } = await start(1, entry());
        await api.clearStorage();
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(store.getState().theme).toBe("dark");
        expect(disk.state()).toEqual({ theme: "dark", notes: [] });
        expect(disk.reads).toBe(1);
      });

      it("counts for a later load that failed, too", async () => {
        const disk = createDisk(isSlow, entry());
        const { store, api } = open(disk.raw, { throttleMs });
        await api.flush();
        // Another tab saves, and this one can't read it.
        const newer = { theme: "red", notes: ["mine", "newer"] };
        disk.items.set("app", entry(newer));
        disk.failing = 2;
        await api.rehydrate();
        disk.failing = 0;
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()).toEqual(newer);
        expect(store.getState()).toEqual({ ...initial, ...newer });
      });

      it("doesn’t remove the entry either, with `skipPersist`", async () => {
        const disk = createDisk(isSlow, entry());
        disk.failing = 1;
        const { store, api } = open(disk.raw, {
          throttleMs,
          skipPersist: ({ theme }) => theme === "dark",
        });
        await until(api.hasHydrated);
        store.setState({ theme: "dark" });
        await api.flush();
        expect(disk.state()).toEqual(theirs);
      });
    });

it("reads again with Valtio, which tells its changes later, also with flush()", async () => {
  for (const throttleMs of [undefined, 1000]) {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const state = proxy({ ...initial });
    const api = persistProxy<State, Saved>(state, {
      name: "app",
      storage: createJSONStorage<Saved>(() => disk.raw),
      partialize: ({ theme, notes }) => ({ theme, notes: [...notes] }),
      onError() {},
      throttleMs,
    });
    ends.push(api.destroy);
    await until(api.hasHydrated);
    // With `throttleMs`, this one waits already.
    state.menu = true;
    await wait();
    state.theme = "dark";
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual(theirs);
    expect(state.notes).toEqual(["mine"]);
  }
});

describe("while the store reads again", () => {
  const start = async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    const tab = open(disk.raw);
    await until(tab.api.hasHydrated);
    const told: string[] = [];
    tab.api.onHydrate(() => told.push("begins"));
    tab.api.onFinishHydration(() => told.push("ends"));
    tab.store.setState({ theme: "dark" });
    await until(() => disk.reads === 2);
    return { disk, told, ...tab };
  };

  it("a load that the app asks for is told, and ends once", async () => {
    const { api, disk, store, told } = await start();
    const isLoaded = api.rehydrate();
    expect(api.hasHydrated()).toBe(false);
    expect(told).toEqual(["begins"]);
    await isLoaded;
    expect(await api.flush()).toBe(true);
    expect(api.hasHydrated()).toBe(true);
    expect(told).toEqual(["begins", "ends"]);
    expect(store.getState().notes).toEqual(["mine"]);
    expect(disk.state()).toEqual(theirs);
  });

  it("a clear ends it, and nobody is told", async () => {
    const { api, disk, store, told } = await start();
    await api.clearStorage();
    expect(api.hasHydrated()).toBe(true);
    await wait(10);
    expect(store.getState().notes).toEqual([]);
    expect(disk.items.size).toBe(0);
    store.setState({ theme: "red" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()).toEqual({ theme: "red", notes: [] });
    expect(told).toEqual([]);
  });

  it("another tab that clears doesn’t take the page away", async () => {
    const disk = createDisk(true, entry());
    disk.failing = 1;
    let hear!: (event: any) => void;
    const { api, store } = open(disk.raw, {
      crossTab: true,
      crossTabEventTarget: {
        addEventListener: (_: string, listener: any) => (hear = listener),
        removeEventListener() {},
      } as never,
      onCrossTabRemove: () => store.setState(initial, true),
    });
    await until(api.hasHydrated);
    let count = 0;
    api.onHydrate(() => count++);
    store.setState({ theme: "dark" });
    await until(() => disk.reads === 2);
    disk.items.clear();
    hear({ key: "app", newValue: null });
    expect(api.hasHydrated()).toBe(true);
    await api.flush();
    await wait(10);
    expect(store.getState()).toEqual(initial);
    expect(disk.items.size).toBe(0);
    expect(count).toBe(0);
  });
});

describe("a load that failed for another reason", () => {
  it("is as before for a broken entry: the next change replaces it", async () => {
    const disk = createDisk(true, "{");
    const { store, api, heard } = open(disk.raw);
    await api.flush();
    store.setState({ theme: "dark" });
    expect(await api.flush()).toBe(true);
    expect(disk.state()?.theme).toBe("dark");
    expect(heard).toEqual(["hydrate"]);
  });

  it("is as before when `migrate` or `merge` throws", async () => {
    const no = () => {
      throw new Error("no");
    };
    for (const options of [{ version: 1, migrate: no }, { merge: no }]) {
      const disk = createDisk(true, entry());
      const { store, api, heard } = open(disk.raw, options);
      await api.flush();
      store.setState({ theme: "dark" });
      expect(await api.flush()).toBe(true);
      expect(disk.state()?.theme).toBe("dark");
      expect(heard).toHaveLength(1);
    }
  });

  it("goes on with a new key when the old one is lost", async () => {
    const createKey = () =>
      crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
        "encrypt",
        "decrypt",
      ]);
    const disk = createDisk(true);
    const with_ = (key: CryptoKey) =>
      open(createEncryptedStorage(() => disk.raw, { key })!);
    const old = with_(await createKey());
    old.store.setState(theirs);
    expect(await old.api.flush()).toBe(true);
    old.api.destroy();

    const key = await createKey();
    const now = with_(key);
    await now.api.flush();
    now.store.setState({ theme: "dark" });
    expect(await now.api.flush()).toBe(true);
    expect(now.heard).toEqual(["hydrate", "hydrate"]);
    const next = with_(key);
    await next.api.flush();
    expect(next.store.getState().theme).toBe("dark");
  });
});

/** The lines of the guide "With the wrong key", as they stand there. */
const runGuide = (store: object, storage: object): PersistApi<State, Saved> => {
  const guide = readFileSync(
    new URL("../../apps/docs/content/guides/encrypt.mdx", import.meta.url),
    "utf8",
  );
  const [code] = /^const saved = persistStore[^]*?^\}\);$/m.exec(guide)!;
  const saved = new Function(
    "persistStore",
    "store",
    "storage",
    `${code}\nreturn saved;`,
  )(persistStore, store, storage);
  ends.push(saved.destroy);
  return saved;
};

it("keeps the entry for the right key, with the lines of the guide", async () => {
  const createKey = () =>
    crypto.subtle.generateKey({ name: "AES-GCM", length: 256 }, false, [
      "encrypt",
      "decrypt",
    ]);
  const disk = createDisk(true);
  const attach = (key: CryptoKey) => {
    const store = createStore(() => initial);
    const storage = createJSONStorage<Saved>(
      () => createEncryptedStorage(() => disk.raw, { key })!,
    );
    const saved = runGuide(store, storage!);
    return { store, saved };
  };
  const right = await createKey();
  const first = attach(right);
  first.store.setState(theirs);
  await first.saved.flush();
  first.saved.destroy();
  const before = disk.items.get("app:notes");

  const wrong = attach(await createKey());
  await wait(20);
  wrong.store.setState({ theme: "dark" });
  await wait(30);
  expect(disk.items.get("app:notes")).toBe(before!);

  const again = attach(right);
  await again.saved.flush();
  expect(again.store.getState().notes).toEqual(["mine"]);
});

it("tells it with the lines of the guide also when the read fails at once", async () => {
  // Then `onError` calls before `persistStore` has given anything back.
  const caught: unknown[] = [];
  const catchIt = (error: unknown) => void caught.push(error);
  process.on("uncaughtException", catchIt);
  ends.push(() => process.off("uncaughtException", catchIt));
  const disk = createDisk(false);
  disk.items.set("app:notes", entry());
  disk.failing = 1;
  const store = createStore(() => initial);
  runGuide(store, createJSONStorage<Saved>(() => disk.raw)!);
  await wait(20);
  store.setState({ theme: "dark" });
  await wait(20);
  expect(JSON.parse(disk.items.get("app:notes")!).state).toEqual(theirs);
  expect(caught).toEqual([]);
});

describe("a migration that another tab clears", () => {
  for (const isSlow of [true, false])
    for (const when of ["during `migrate`", "right before the write"])
      it(`writes nothing back, ${when}, with a storage that answers ${isSlow ? "later" : "at once"}`, async () => {
        const disk = createDisk(isSlow, entry());
        const { store, api, heard } = open(disk.raw, {
          version: 1,
          async migrate(old) {
            if (when === "during `migrate`") disk.items.clear();
            await wait();
            disk.items.clear();
            return old as Saved;
          },
        });
        expect(await api.flush()).toBe(true);
        await wait(10);
        expect(disk.items.size).toBe(0);
        // As with an empty storage.
        expect(store.getState()).toEqual(initial);
        expect(heard).toEqual([]);
        store.setState({ theme: "dark" });
        expect(await api.flush()).toBe(true);
        expect(disk.state()?.theme).toBe("dark");
      });

  it("is saved as before when only that look fails", async () => {
    const disk = createDisk(true, entry());
    const { store, api } = open(disk.raw, {
      version: 1,
      migrate(old) {
        disk.failing = 1;
        return { ...(old as Saved), theme: "dark" };
      },
    });
    expect(await api.flush()).toBe(true);
    expect(store.getState().theme).toBe("dark");
    expect(disk.state()?.theme).toBe("dark");
  });
});
