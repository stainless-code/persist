import { afterEach, beforeEach, describe, expect, it } from "bun:test";

import { createStore } from "zustand/vanilla";

import { createCompressedStorage } from "../adapters/backends/compressed";
import { createEncryptedStorage } from "../adapters/backends/encrypted";
import { persistStore } from "../adapters/sources/zustand";
import { MemoryStorage } from "../testing/memory-storage";
import { persistFormSource } from "./form";
import { createJSONStorage, createSessionStorage } from "./persist-core";
import type { PersistOptions, PersistStorage } from "./persist-core";

const wait = (ms = 5) => new Promise((resolve) => setTimeout(resolve, ms));

/** Puts these in the place of the globals, and `undefined` takes one away. */
const world = globalThis as Record<string, any>;
const before = new Map<string, PropertyDescriptor | undefined>();
const replace = (name: string, descriptor: PropertyDescriptor) => {
  if (!before.has(name))
    before.set(name, Object.getOwnPropertyDescriptor(world, name));
  Object.defineProperty(world, name, { configurable: true, ...descriptor });
};
const blocked: PropertyDescriptor = {
  get() {
    throw new DOMException("denied", "SecurityError");
  },
};
let local: MemoryStorage;
beforeEach(() => {
  local = new MemoryStorage();
  replace("localStorage", { value: local });
  replace("window", { value: new EventTarget() });
});
afterEach(() => {
  for (const [name, descriptor] of before)
    if (descriptor) Object.defineProperty(world, name, descriptor);
    else delete world[name];
  before.clear();
});

const save = async (options: Partial<PersistOptions<any>>) => {
  const heard: string[] = [];
  const store = createStore(() => ({ n: 0 }));
  const api = persistStore(store, {
    name: "app",
    onError: (error, { phase }) =>
      heard.push(`${phase}: ${(error as Error).message}`),
    ...options,
  });
  store.setState({ n: 1 });
  const isSaved = await api.flush();
  api.destroy();
  return { heard, isSaved, isInLocal: local.getItem("app") !== null };
};

describe("a storage that was chosen", () => {
  // Each one, where it can't be made.
  const rows: [string, () => PersistStorage<any> | undefined][] = [
    [
      "createSessionStorage(), and the browser blocks it",
      () => {
        replace("sessionStorage", blocked);
        return createSessionStorage();
      },
    ],
    [
      "createCompressedStorage(), and there is no CompressionStream",
      () => {
        replace("CompressionStream", { value: undefined });
        // As in the guide "Encrypt or compress".
        return createJSONStorage(
          () => createCompressedStorage(() => new MemoryStorage())!,
        );
      },
    ],
    [
      "createJSONStorage(sessionStorage) without the arrow, in plain JavaScript",
      () => createJSONStorage(new MemoryStorage() as never),
    ],
    [
      "createEncryptedStorage(), and the page has no crypto.subtle",
      () => {
        const key = {} as CryptoKey;
        replace("crypto", { value: {} });
        return createJSONStorage(
          () => createEncryptedStorage(() => local, { key })!,
        );
      },
    ],
    ["undefined, from a condition of the app", () => undefined],
  ];
  for (const [what, make] of rows)
    it(`is never swapped for localStorage: ${what}`, async () => {
      const storage = make();
      expect(storage).toBeUndefined();
      const { heard, isSaved, isInLocal } = await save({ storage });
      expect(isInLocal).toBe(false);
      expect(isSaved).toBe(false);
      expect(heard).toHaveLength(1);
      expect(heard[0]).toMatch(/^hydrate: .*For localStorage, leave it out/);
    });

  it("is told as what it is, in plain JavaScript", async () => {
    const promise = Promise.resolve(
      createJSONStorage(() => new MemoryStorage()),
    );
    for (const [storage, text] of [
      [null, "`storage` is `null`. For localStorage, leave it out."],
      [
        promise,
        "`storage` has no `getItem`. If it is a promise, await it first.",
      ],
    ] as const) {
      const { heard, isSaved, isInLocal } = await save({
        storage: storage as never,
      });
      expect([isSaved, isInLocal]).toEqual([false, false]);
      expect(heard).toHaveLength(1);
      expect(heard[0]).toEndWith(text);
    }
  });

  it("is localStorage when nothing was chosen", async () => {
    const { heard, isSaved, isInLocal } = await save({});
    expect([isInLocal, isSaved]).toEqual([true, true]);
    expect(heard).toEqual([]);
  });

  it("is told without the advice when nothing was chosen and localStorage is blocked", async () => {
    replace("localStorage", blocked);
    const { heard } = await save({});
    expect(heard).toHaveLength(1);
    expect(heard[0]).toEndWith("storage unavailable.");
  });

  it("is told on a server as before, where that is normal", async () => {
    replace("window", { value: undefined });
    replace("localStorage", { value: undefined });
    for (const options of [{}, { storage: undefined }]) {
      const { heard } = await save(options);
      expect(heard).toHaveLength(1);
      expect(heard[0]).toEndWith("storage unavailable.");
    }
  });

  it("is never swapped for a draft of a form either", async () => {
    const open = async (options: { storage?: undefined }) => {
      const heard: string[] = [];
      let values = { text: "" };
      let listener = () => {};
      const read = () => ({
        values,
        defaults: { text: "" },
        isSubmitting: false,
        sent: 0,
        isNew: true,
      });
      const api = persistFormSource<{ text: string }, "text">(
        {
          tellsAfterReset: false,
          read,
          write() {},
          subscribe(tell) {
            listener = () => tell(read());
            return () => {};
          },
        },
        Object.assign(options, {
          name: "form",
          fields: ["text"] as const,
          onError: (error: unknown) => heard.push((error as Error).message),
        }),
      );
      listener();
      await wait();
      values = { text: "Dear team" };
      listener();
      const isSaved = await api.flush();
      api.destroy();
      return { heard, isSaved, isInLocal: local.getItem("form") !== null };
    };
    class Options {
      get storage() {
        return undefined;
      }
    }
    for (const options of [{ storage: undefined }, new Options()]) {
      const chosen = await open(options);
      expect([chosen.isInLocal, chosen.isSaved]).toEqual([false, false]);
      expect(chosen.heard).toHaveLength(1);
    }
    expect(await open({})).toEqual({
      heard: [],
      isSaved: true,
      isInLocal: true,
    });
  });
});
