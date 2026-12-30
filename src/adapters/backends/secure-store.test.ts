import { beforeEach, describe, expect, it, mock } from "bun:test";

import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";
import { waitForHydration } from "../../testing/wait-for-hydration";

const store = new Map<string, string>();

/** The rule of Secure Store for keys. */
const check = (key: string) => {
  if (!/^[\w.-]+$/.test(key)) throw new Error("Invalid key");
};
/** What goes wrong at one call to Secure Store. `null` is a call that works. */
type Trouble =
  | "fails"
  | "fails, though it was done"
  | "killed before"
  | "killed after";
let trouble: (call: number) => Trouble | null = () => null;
let calls = 0;
let isDead = false;

/** One call. After the app was killed, no answer comes, and nothing is done any more. */
const callStore = async <T>(key: string, run: () => T): Promise<T> => {
  check(key);
  const never = new Promise<never>(() => {});
  if (isDead) return never;
  const now = trouble(++calls);
  isDead = now === "killed before" || now === "killed after";
  if (now === "fails") throw new Error("fails");
  if (now === "killed before") return never;
  const answer = run();
  if (now === "killed after") return never;
  if (now) throw new Error(now);
  return answer;
};

void mock.module("expo-secure-store", () => ({
  getItemAsync: (key: string) => callStore(key, () => store.get(key) ?? null),
  setItemAsync: (key: string, value: string) =>
    callStore(key, () => void store.set(key, value)),
  deleteItemAsync: (key: string) =>
    callStore(key, () => void store.delete(key)),
}));

/** Where 0.8.0 and older saved a name. */
const oldKey = (name: string) => name.replace(/[^\w.-]/g, "_");

const { secureStoreStateStorage, createSecureStoreStorage } =
  await import("./secure-store");
const { persistSource } = await import("../../core/persist-core");

let starts = 0;
/** The storage of an app that has just started, and remembers nothing. */
const start = async () => {
  isDead = false;
  trouble = () => null;
  const path = `./secure-store.ts?start=${++starts}`;
  const loaded = (await import(path)) as typeof import("./secure-store");
  return loaded.secureStoreStateStorage();
};

describe("createSecureStoreStorage", () => {
  beforeEach(() => {
    store.clear();
    trouble = () => null;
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
    const storage = await start();
    for (const name of names) await storage.setItem(name, `of ${name}`);
    for (const name of names)
      expect(await storage.getItem(name)).toBe(`of ${name}`);
    expect(store.size).toBe(names.length);
  });

  it("a name that Secure Store takes keeps its key", async () => {
    const storage = await start();
    const names = ["token", "auth_token", "user.prefs-v2", "_", "auth_.x_"];
    for (const name of names) {
      store.set(name, "saved before");
      expect(await storage.getItem(name)).toBe("saved before");
      await storage.setItem(name, "new");
      expect(store.get(name)).toBe("new");
    }
    expect([...store.keys()]).toEqual(names);
  });

  it.each(["auth:token:v1", "auth:access_token", "app:user_prefs"])(
    "%s finds what it has saved under its old key, and moves it with the next write",
    async (name) => {
      const storage = await start();
      store.set(oldKey(name), "saved before");
      expect(await storage.getItem(name)).toBe("saved before");

      trouble = () => "fails";
      await expect(storage.setItem(name, "new")).rejects.toThrow();
      trouble = () => null;
      expect(await storage.getItem(name)).toBe("saved before");

      await storage.setItem(name, "new");
      expect(await storage.getItem(name)).toBe("new");
      expect(store.size).toBe(1);
      expect(store.has(oldKey(name))).toBe(false);
    },
  );

  it("never gives an old entry to a name that could be somebody else's", async () => {
    const pairs = [
      ["auth:王伟", "auth:李娜"],
      ["jo+work@x", "jo_work@x"],
      ["auth:jo_work", "auth:jo+work"],
      ["auth_jo_work", "auth_jo+work"],
      ["auth:jo_x", "auth:jo x"],
    ] as const;
    for (const [owner, other] of pairs) {
      const storage = await start();
      store.set(oldKey(owner), `of ${owner}`);
      expect([other, await storage.getItem(other)]).toEqual([other, null]);
      await storage.setItem(other, "own");
      expect(store.get(oldKey(owner))).toBe(`of ${owner}`);
    }
  });

  it("leaves a name alone that is the old key of another one, once that one has moved", async () => {
    store.set("auth_token", "saved before");
    const storage = await start();
    expect(await storage.getItem("auth:token")).toBe("saved before");
    await storage.setItem("auth:token", "of auth:token");
    await storage.setItem("auth_token", "of auth_token");
    for (const app of [storage, await start()]) {
      expect(await app.getItem("auth:token")).toBe("of auth:token");
      await app.setItem("auth:token", "of auth:token");
      expect(await app.getItem("auth_token")).toBe("of auth_token");
    }
    await storage.removeItem("auth:token");
    expect(await storage.getItem("auth:token")).toBeNull();
    expect(await storage.getItem("auth_token")).toBe("of auth_token");
  });

  it("no name gets the new entry of another through an old key", async () => {
    const storage = await start();
    await storage.setItem("auth:bob", "of bob");
    // The old key of the first and the second name itself are the key of `auth:bob`.
    for (const name of ["auth:.3a:bob", "auth_.3a_bob"]) {
      expect(await storage.getItem(name)).toBeNull();
      await storage.setItem(name, "own");
      await storage.removeItem(name);
    }
    expect(await storage.getItem("auth:bob")).toBe("of bob");
  });

  it("removing an entry removes the old key as well", async () => {
    const storage = await start();
    for (const name of ["auth:token:v1", "auth:王伟", "jo+work", "token"]) {
      store.set(oldKey(name), "saved before");
      await storage.removeItem(name);
      expect(store.size).toBe(0);
      expect(await storage.getItem(name)).toBeNull();
    }
  });

  it("keeps the order of calls that are made while an entry moves", async () => {
    store.set("auth_token", "saved before");
    const storage = await start();
    const answers = [
      storage.getItem("auth:token"),
      storage.setItem("auth:token", "1"),
      storage.setItem("auth:token", "2"),
      storage.getItem("auth:token"),
      storage.removeItem("auth:token"),
      storage.getItem("auth:token"),
    ];
    expect(await Promise.all(answers)).toEqual([
      "saved before",
      undefined,
      undefined,
      "2",
      undefined,
      null,
    ]);
    expect(store.size).toBe(0);
  });

  itImportsOnlyFromCore(new URL("./secure-store.ts", import.meta.url));
});

describe("an entry of 0.8.0, when one call to Secure Store goes wrong", () => {
  const name = "auth:token";
  const runs = {
    load: ["load"],
    save: ["save 1"],
    "load, save": ["load", "save 1"],
    "load, two saves": ["load", "save 1", "save 2"],
    remove: ["remove"],
    "load, remove": ["load", "remove"],
    "load, save, remove": ["load", "save 1", "remove"],
    "save, remove, save": ["save 1", "remove", "save 2"],
  };
  const troubles: Trouble[] = [
    "fails",
    "fails, though it was done",
    "killed before",
    "killed after",
  ];
  type Storage = Awaited<ReturnType<typeof start>>;

  /** Every entry that may be there now. More than one after a call without an answer. */
  type May = (string | null)[];

  /** Runs the steps until the app is killed, and says what may be there after that. */
  async function run(
    storage: Storage,
    steps: string[],
    before: May,
    kind: Trouble = "fails",
  ) {
    let may = before;
    let hasSaved = false;
    for (const step of steps) {
      const [what, value = null] = step.split(" ");
      const work =
        what === "load"
          ? storage.getItem(name)
          : what === "save"
            ? storage.setItem(name, value!)
            : storage.removeItem(name);
      const end = await Promise.race([
        Promise.resolve(work).then(
          (answer) => ({ answer }),
          () => "failed" as const,
        ),
        new Promise<"killed">((resolve) => setTimeout(resolve, 1, "killed")),
      ]);
      if (what === "load") {
        if (typeof end === "object")
          expect(may).toContain(end.answer as string);
      } else if (end === "failed") {
        // A save that fails leaves the last good entry. A removal may have been done, and so
        // may a call that only says that it failed.
        if (what === "remove" || kind !== "fails") may = [...may, value];
      } else if (end === "killed") {
        may = [...may, value];
        // The only moment in which the old entry can be lost.
        if (what === "save" && !hasSaved) may.push(null);
      } else {
        may = [value];
      }
      if (end === "killed") break;
      if (what === "save" && typeof end === "object") hasSaved = true;
    }
    return may;
  }

  describe.each(Object.entries(runs))("%s", (_, steps) => {
    it.each(troubles)("a call %s", async (kind) => {
      for (let at = 1; ; at++) {
        store.clear();
        store.set(oldKey(name), "0");
        const first = await start();
        calls = 0;
        trouble = (call) => (call === at ? kind : null);
        const may = await run(first, steps, ["0"], kind);
        const wasReached = calls >= at;

        const second = await start();
        const loaded = await second.getItem(name);
        expect([at, may]).toEqual([at, expect.arrayContaining([loaded])]);
        // Without another problem from here on, a removal is one for good.
        const after = new Map(store);
        for (const later of [
          ["remove"],
          ["load", "remove"],
          ["save 3", "remove"],
          ["load", "save 3"],
          ["load", "save 3", "remove"],
        ]) {
          store.clear();
          for (const [key, value] of after) store.set(key, value);
          const [last] = await run(await start(), later, [loaded]);
          for (let i = 0; i < 2; i++)
            expect([at, await (await start()).getItem(name)]).toEqual([
              at,
              last!,
            ]);
        }
        if (!wasReached) break;
      }
    });
  });
});
