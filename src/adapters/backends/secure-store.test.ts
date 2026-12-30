import { beforeEach, describe, expect, it, mock } from "bun:test";

import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";
import { waitForHydration } from "../../testing/wait-for-hydration";

const store = new Map<string, string>();

/** The rule of Secure Store for keys. */
const check = (key: string) => {
  if (!/^[\w.-]+$/.test(key)) throw new Error("Invalid key");
};
let deletions = 0;
/** The deletion that fails, if any. */
let failing = 0;

void mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => {
    check(key);
    return store.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    check(key);
    store.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    check(key);
    if (++deletions === failing) throw new Error("locked");
    store.delete(key);
  },
}));

/** Where 0.8.0 and older saved a name. */
const oldKey = (name: string) => name.replace(/[^\w.-]/g, "_");

const { secureStoreStateStorage, createSecureStoreStorage } =
  await import("./secure-store");
const { persistSource } = await import("../../core/persist-core");

describe("createSecureStoreStorage", () => {
  beforeEach(() => {
    store.clear();
    deletions = failing = 0;
  });

  it("secureStoreStateStorage maps the async backend", async () => {
    const storage = secureStoreStateStorage();
    expect(await storage.getItem("missing")).toBeNull();

    await storage.setItem("k", "v");
    expect(await storage.getItem("k")).toBe("v");

    await storage.removeItem("k");
    expect(await storage.getItem("k")).toBeNull();
  });

  it("createSecureStoreStorage round-trips through persistSource", async () => {
    const storage = createSecureStoreStorage<{ count: number }>()!;

    const source = createMockSource({ count: 0 });
    const persist = persistSource(source, { name: "secure-json", storage });
    await waitForHydration(persist.hasHydrated);

    source.setState(() => ({ count: 7 }));
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect((await storage.getItem("secure-json"))?.state.count).toBe(7);

    const source2 = createMockSource({ count: 0 });
    const persist2 = persistSource(source2, {
      name: "secure-json",
      storage,
      skipHydration: true,
    });
    await persist2.rehydrate();
    expect(source2.state.count).toBe(7);

    persist.destroy();
    persist2.destroy();
  });

  it("sanitizes colon-style persist names for SecureStore key charset", async () => {
    const storage = createSecureStoreStorage<{ token: string }>()!;
    const name = "auth:token:v1";
    const sanitizedKey = "auth_token_v1";

    const source = createMockSource({ token: "" });
    const persist = persistSource(source, { name, storage });
    await waitForHydration(persist.hasHydrated);

    source.setState(() => ({ token: "secret" }));
    await new Promise((resolve) => setTimeout(resolve, 0));

    expect(store.has(sanitizedKey)).toBe(true);
    expect(store.has(name)).toBe(false);
    expect(JSON.parse(store.get(sanitizedKey)!).state.token).toBe("secret");

    const source2 = createMockSource({ token: "" });
    const persist2 = persistSource(source2, {
      name,
      storage,
      skipHydration: true,
    });
    await persist2.rehydrate();
    expect(source2.state.token).toBe("secret");

    persist.destroy();
    persist2.destroy();
  });

  it.each([
    "auth_token",
    "auth:token:v1",
    "app:user_prefs",
    "user.prefs-v2",
    "42",
  ])("%s has the key that it had in 0.8.0", async (name) => {
    const storage = secureStoreStateStorage();
    store.set(oldKey(name), "saved before");
    expect(await storage.getItem(name)).toBe("saved before");
    await storage.setItem(name, "new");
    expect([...store]).toEqual([[oldKey(name), "new"]]);
    await storage.removeItem(name);
    expect(store.size).toBe(0);
  });

  it("no two names have the same key, apart from `:` and `_`", async () => {
    const storage = secureStoreStateStorage();
    const signs = [
      "a",
      "_",
      ":",
      ".",
      "3",
      "+",
      "@",
      " ",
      "é",
      "王",
      "伟",
      "😀",
    ];
    const parts = [
      ...signs,
      "_.3a_",
      "_.2b_",
      ".2b",
      ".5f:",
      "\ud800",
      "e\u0301",
    ];
    const names = new Map<string, string>();
    for (const a of ["", ...parts])
      for (const b of ["", ...parts])
        for (const c of ["", ...parts])
          for (const d of parts) {
            const name = a + b + c + d;
            // Two names that differ only in this share an entry, unless they look like a
            // key with codes, or have another sign.
            const same = name.replaceAll(":", "_");
            store.clear();
            await storage.setItem(name, "");
            const [key] = store.keys();
            const other = names.get(key!) ?? name;
            expect(other.replaceAll(":", "_")).toBe(same);
            if (/[^\w.:-]/.test(name)) expect(other).toBe(name);
            names.set(key!, name);
          }
    expect(names.size).toBeGreaterThan(50_000);
  });

  it.each([
    ["auth:王伟", "auth:李娜"],
    ["jo+work@x", "jo_work@x"],
    ["auth_jo_work", "auth_jo+work"],
    ["auth:jo:work", "auth:jo@work"],
  ])("what 0.8.0 saved for %s isn't given to %s", async (owner, other) => {
    const storage = secureStoreStateStorage();
    store.set(oldKey(owner), "of the owner");
    expect(await storage.getItem(other)).toBeNull();
    await storage.setItem(other, "own");
    expect(await storage.getItem(other)).toBe("own");
    expect(store.get(oldKey(owner))).toBe("of the owner");
  });

  it("removing an entry removes the old key as well, or fails", async () => {
    const storage = secureStoreStateStorage();
    for (failing of [1, 2, 0]) {
      store.set(oldKey("auth:王伟"), "saved before");
      await storage.setItem("auth:王伟", "new");
      deletions = 0;
      const removal = storage.removeItem("auth:王伟");
      if (failing) await expect(removal).rejects.toThrow("locked");
      else await removal;
    }
    expect(store.size).toBe(0);
  });

  it("removing an entry leaves the one whose key looks like the old one", async () => {
    const storage = secureStoreStateStorage();
    await storage.setItem("a+b", "of a+b");
    await storage.removeItem("a@.2b@b"); // its old key is the key of `a+b`
    expect(await storage.getItem("a+b")).toBe("of a+b");
  });

  itImportsOnlyFromCore(new URL("./secure-store.ts", import.meta.url));
});
