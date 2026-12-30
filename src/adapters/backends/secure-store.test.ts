import { beforeEach, describe, expect, it, mock } from "bun:test";

import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";
import { waitForHydration } from "../../testing/wait-for-hydration";

const store = new Map<string, string>();

/** The rule of Secure Store for keys. */
const check = (key: string) => {
  if (!/^[\w.-]+$/.test(key)) throw new Error("Invalid key");
};
let isFull = false;

void mock.module("expo-secure-store", () => ({
  getItemAsync: async (key: string) => {
    check(key);
    return store.get(key) ?? null;
  },
  setItemAsync: async (key: string, value: string) => {
    check(key);
    if (isFull) throw new Error("full");
    store.set(key, value);
  },
  deleteItemAsync: async (key: string) => {
    check(key);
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
    isFull = false;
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
    const sanitizedKey = "auth_.3a_token_.3a_v1";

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

  it("names that differ have entries of their own", async () => {
    const names = [
      "auth:王伟",
      "auth:李娜",
      "auth:Юлия",
      "auth:Олег",
      "auth:😀",
      "auth:😁",
      "jo+work@x",
      "jo_work@x",
      "jo work@x",
      "jo:work@x",
      "jo-work@x",
      "auth:token",
      "auth_token",
      "auth/token",
      "auth.token",
      "authtoken",
      "auth_.3a_token",
      "auth:.3a:token",
      "auth_3a_token",
      ":",
      "_",
      ".",
      "é",
      "e\u0301",
      "\ud800",
      "\ud801",
      "a\u0001",
      "a\u00011",
      "a\u0011",
    ];
    const storage = secureStoreStateStorage();
    for (const name of names) {
      expect([name, await storage.getItem(name)]).toEqual([name, null]);
      await storage.setItem(name, `of ${name}`);
    }
    for (const name of names)
      expect(await storage.getItem(name)).toBe(`of ${name}`);
    for (const name of names) {
      await storage.removeItem(name);
      expect(await storage.getItem(name)).toBeNull();
    }
    expect(store.size).toBe(0);
  });

  it("a name without other signs keeps its key", async () => {
    const storage = secureStoreStateStorage();
    for (const name of ["token", "auth.42", "auth-0b9f7c1e-5d0a-4a55"]) {
      store.set(name, "saved before");
      expect(await storage.getItem(name)).toBe("saved before");
      await storage.setItem(name, "new");
      expect(store.get(name)).toBe("new");
    }
    expect(store.size).toBe(3);
  });

  it("finds what a name with colons has saved under its old key, and moves it with the next write", async () => {
    const storage = secureStoreStateStorage();
    store.set("auth_token_v1", "saved before");
    expect(await storage.getItem("auth:token:v1")).toBe("saved before");

    isFull = true;
    await expect(storage.setItem("auth:token:v1", "new")).rejects.toThrow();
    expect(await storage.getItem("auth:token:v1")).toBe("saved before");

    isFull = false;
    await storage.setItem("auth:token:v1", "new");
    expect(await storage.getItem("auth:token:v1")).toBe("new");
    expect([...store.keys()]).toEqual(["auth_.3a_token_.3a_v1"]);
  });

  it("never gives an old entry to a name that could be somebody else's", async () => {
    const storage = secureStoreStateStorage();
    const pairs = [
      ["auth:王伟", "auth:李娜"],
      ["jo+work@x", "jo_work@x"],
      ["auth:jo+work", "auth:jo_work"],
      ["jo+work", "jo_work"],
      ["auth_jo+work", "auth_jo_work"],
    ] as const;
    for (const [owner, other] of pairs) {
      store.set(oldKey(owner), `of ${owner}`);
      expect([other, await storage.getItem(other)]).toEqual([other, null]);
      // It isn't even clear for the owner. Saving leaves the old entry alone.
      expect([owner, await storage.getItem(owner)]).toEqual([owner, null]);
      await storage.setItem(other, "own");
      expect(store.get(oldKey(owner))).toBe(`of ${owner}`);
    }
  });

  it("no name gets the new entry of another through an old key", async () => {
    const storage = secureStoreStateStorage();
    await storage.setItem("auth:bob", "of bob");
    // Its old key is the new key of `auth:bob`.
    expect(await storage.getItem("auth:.3a:bob")).toBeNull();
    await storage.setItem("auth:.3a:bob", "own");
    await storage.removeItem("auth:.3a:bob");
    expect(await storage.getItem("auth:bob")).toBe("of bob");
  });

  it("removing an entry removes the old key as well", async () => {
    const storage = secureStoreStateStorage();
    for (const name of ["auth:token:v1", "auth:王伟", "jo_work", "token"]) {
      store.set(oldKey(name), "saved before");
      await storage.removeItem(name);
      expect(store.size).toBe(0);
      expect(await storage.getItem(name)).toBeNull();
    }
  });

  itImportsOnlyFromCore(new URL("./secure-store.ts", import.meta.url));
});
