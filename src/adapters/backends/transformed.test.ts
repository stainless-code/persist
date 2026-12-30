import { beforeAll, beforeEach, describe, expect, it } from "bun:test";

import {
  createJSONStorage,
  createPersistRegistry,
  persistSource,
} from "../../core/persist-core";
import type { StateStorage } from "../../core/persist-core";
import { MemoryStorage } from "../../testing/memory-storage";
import { createMockSource } from "../../testing/mock-source";
import { createCompressedStorage } from "./compressed";
import { createEncryptedStorage } from "./encrypted";

// Encrypting and compressing take a moment. Nothing may overtake a save in it.

const settle = (ms = 20) => new Promise((resolve) => setTimeout(resolve, ms));

let key: CryptoKey;
let memory: MemoryStorage;
beforeAll(async () => {
  key = await crypto.subtle.generateKey(
    { name: "AES-GCM", length: 256 },
    false,
    ["encrypt", "decrypt"],
  );
});
beforeEach(() => {
  memory = new MemoryStorage();
});

/** Answers later, but in order, as IndexedDB does. */
const slow = (): StateStorage => {
  let last: Promise<unknown> = Promise.resolve();
  const later = <T>(work: () => T): Promise<T> => {
    const mine = last.then(() => settle(1)).then(work);
    last = mine.catch(() => {});
    return mine;
  };
  return {
    getItem: (name) => later(() => memory.getItem(name)),
    setItem: (name, raw) => later(() => memory.setItem(name, raw)),
    removeItem: (name) => later(() => memory.removeItem(name)),
  };
};

const wrappers: Record<string, (backend: StateStorage) => StateStorage> = {
  createEncryptedStorage: (backend) =>
    createEncryptedStorage(() => backend, { key })!,
  createCompressedStorage: (backend) => createCompressedStorage(() => backend)!,
  "both of them": (backend) =>
    createEncryptedStorage(() => createCompressedStorage(() => backend)!, {
      key,
    })!,
};
const backends: Record<string, () => StateStorage> = {
  "answers at once": () => memory,
  "answers later": slow,
};

for (const [name, wrap] of Object.entries(wrappers)) {
  for (const [how, open] of Object.entries(backends)) {
    describe(`${name} over a storage that ${how}`, () => {
      it("removes what is still being saved", async () => {
        const storage = wrap(open());
        const saving = storage.setItem("k", "secret");
        await storage.removeItem("k");
        await saving;
        await settle();
        expect(memory.getItem("k")).toBeNull();
        expect(await storage.getItem("k")).toBeNull();
      });

      it("reads what is still being saved", async () => {
        const storage = wrap(open());
        await storage.setItem("k", "old");
        void storage.setItem("k", "new");
        expect(await storage.getItem("k")).toBe("new");
      });

      it("ends with the last save, also when the one before takes longer", async () => {
        const storage = wrap(open());
        void storage.setItem("k", "x".repeat(4_000_000));
        await storage.setItem("k", "small");
        await settle(150);
        expect(await storage.getItem("k")).toBe("small");
      });

      it("keeps what is saved after a removal", async () => {
        const storage = wrap(open());
        void storage.setItem("k", "one");
        void storage.removeItem("k");
        await storage.setItem("k", "two");
        await settle();
        expect(await storage.getItem("k")).toBe("two");
      });

      it("does so for two storages over the same one", async () => {
        const backend = open();
        const [one, two] = [wrap(backend), wrap(backend)];
        void one.setItem("k", "new");
        expect(await two.getItem("k")).toBe("new");
        void one.setItem("k", "newer");
        await two.removeItem("k");
        await settle();
        expect(memory.getItem("k")).toBeNull();
      });

      it("removes the entry of a store that has just changed", async () => {
        for (const isAll of [false, true]) {
          const registry = createPersistRegistry();
          const source = createMockSource({ text: "" });
          const saved = persistSource(source, {
            name: "app",
            storage: createJSONStorage<{ text: string }>(() => wrap(open())),
            registry,
          });
          await settle();
          source.setState(() => ({ text: "secret" }));
          await (isAll ? registry.clearAll() : saved.clearStorage());
          await settle();
          expect(memory.getItem("app")).toBeNull();
        }
      });
    });
  }

  describe(name, () => {
    it("stays deleted, when other things have changed just before", async () => {
      const storage = createJSONStorage<{ text: string }>(() => wrap(memory))!;
      const source = createMockSource({ text: "", other: 0 });
      const saved = persistSource(source, {
        name: "app",
        storage,
        partialize: ({ text }) => ({ text }),
      });
      await saved.flush();
      source.setState((state) => ({ ...state, text: "secret" }));
      await settle();
      expect(memory.getItem("app")).not.toBeNull();
      // Each of them looks whether the storage still has the entry.
      source.setState((state) => ({ ...state, other: 1 }));
      source.setState((state) => ({ ...state, other: 2 }));
      void storage.removeItem("app");
      await settle();
      expect(memory.getItem("app")).toBeNull();
      saved.destroy();
    });

    it("asks at once if no save is on its way, so before a removal", async () => {
      const storage = wrap(memory);
      await storage.setItem("k", "there");
      const reads = [storage.getItem("k"), storage.getItem("k")];
      void storage.removeItem("k");
      expect(await Promise.all(reads)).toEqual(["there", "there"]);
    });

    it("still removes at once, if the storage does", () => {
      const storage = wrap(memory);
      memory.setItem("k", "there");
      void storage.setItem("k", "new");
      void storage.removeItem("k");
      expect(memory.getItem("k")).toBeNull();
    });

    it("goes on after a save that fails, and tells only that one", async () => {
      let isFull = true;
      const storage = wrap({
        getItem: (item) => memory.getItem(item),
        setItem(item, raw) {
          if (isFull) throw new Error("full");
          memory.setItem(item, raw);
        },
        removeItem: (item) => memory.removeItem(item),
      });
      const failing = Promise.resolve(storage.setItem("k", "one"));
      const reading = storage.getItem("k");
      expect(failing).rejects.toThrow("full");
      expect(await reading).toBeNull();
      isFull = false;
      await storage.setItem("k", "two");
      expect(await storage.getItem("k")).toBe("two");
    });

    it("waits for no storage that never answers, and not for another name", async () => {
      const asked: string[] = [];
      const storage = wrap({
        getItem: async (item) => memory.getItem(item),
        setItem(item, raw) {
          asked.push(`set ${item}`);
          if (item === "hangs") return new Promise<void>(() => {});
          memory.setItem(item, raw);
        },
        removeItem: async (item) => void asked.push(`remove ${item}`),
      });
      void storage.setItem("hangs", "one");
      await storage.setItem("other", "two");
      expect(await storage.getItem("other")).toBe("two");
      expect(await storage.getItem("hangs")).toBeNull();
      await storage.removeItem("hangs");
      expect(asked).toContain("remove hangs");
    });
  });
}
