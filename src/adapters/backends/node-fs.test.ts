import { afterEach, describe, expect, it, mock } from "bun:test";
import * as realFs from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  createJSONStorage,
  createStorage,
  persistSource,
} from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";
import { serovalCodec } from "../codecs/seroval";

// Copies, as the mock below also changes what `realFs` has.
const { chmod, mkdtemp, readFile, readdir, rm, stat, utimes } = realFs;
const real = { rename: realFs.rename, writeFile: realFs.writeFile };
/** What a test puts in the way of the disk. */
let disk: Partial<typeof real> = {};
afterEach(() => {
  disk = {};
});

void mock.module("node:fs/promises", () => ({
  ...realFs,
  rename: (...args: Parameters<typeof real.rename>) =>
    (disk.rename ?? real.rename)(...args),
  writeFile: (...args: Parameters<typeof real.writeFile>) =>
    (disk.writeFile ?? real.writeFile)(...args),
}));

const { nodeFsStateStorage } = await import("./node-fs");

const failure = (code: string) => Object.assign(new Error(code), { code });

/** The disk takes half of the text, and then it has no room left. */
const fullDisk: typeof real.writeFile = async (file, data, options) => {
  const text = String(data);
  await real.writeFile(file, text.slice(0, text.length / 2), options);
  throw failure("ENOSPC");
};

async function tempDir(): Promise<string> {
  return mkdtemp(join(tmpdir(), "persist-nodefs-"));
}

function waitForHydration(hasHydrated: () => boolean, maxTicks = 10_000) {
  return new Promise<void>((resolve, reject) => {
    let ticks = 0;
    const tick = () => {
      if (hasHydrated()) {
        resolve();
        return;
      }
      // Bounded: a hydration regression fails loudly here instead of hanging
      // the suite until the runner's opaque timeout.
      if (++ticks > maxTicks) {
        reject(new Error("waitForHydration: never hydrated"));
        return;
      }
      // node:fs I/O settles on macrotasks — microtasks alone never yield here.
      setTimeout(tick, 0);
    };
    tick();
  });
}

describe("nodeFsStateStorage", () => {
  it("round-trips: setItem then getItem returns the value; removeItem then getItem → null", async () => {
    const dir = await tempDir();
    try {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "v");
      expect(await storage.getItem("k")).toBe("v");
      await storage.removeItem("k");
      expect(await storage.getItem("k")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("getItem returns null for a missing key (no throw)", async () => {
    const dir = await tempDir();
    try {
      const storage = nodeFsStateStorage({ dir });
      expect(await storage.getItem("missing")).toBeNull();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("setItem creates the dir if it does not exist", async () => {
    const base = await tempDir();
    const dir = join(base, "nested", "persist");
    try {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "v");
      const file = (await readdir(dir)).find((f) => f.startsWith("k."));
      expect(file).toBeTruthy();
      expect(await readFile(join(dir, file!), "utf8")).toBe("v");
      expect(await storage.getItem("k")).toBe("v");
    } finally {
      await rm(base, { recursive: true, force: true });
    }
  });

  it("keys with unsafe chars are sanitized to filename-safe segments", async () => {
    const dir = await tempDir();
    try {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("app:prefs:v1", "prefs");
      const files = await readdir(dir);
      // Filename = sanitized segment + hash suffix (collision-resistant).
      expect(files.find((f) => f.startsWith("app_prefs_v1."))).toBeTruthy();
      expect(await storage.getItem("app:prefs:v1")).toBe("prefs");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("distinct keys that sanitize to the same segment don't collide", async () => {
    const dir = await tempDir();
    try {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("app:prefs", "a");
      await storage.setItem("app_prefs", "b");
      const files = await readdir(dir);
      // Both sanitize to `app_prefs` but the hash suffix keeps them distinct.
      expect(files.length).toBe(2);
      expect(await storage.getItem("app:prefs")).toBe("a");
      expect(await storage.getItem("app_prefs")).toBe("b");
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("refuses keys that sanitize to traversal / self / empty segments", async () => {
    const dir = await tempDir();
    try {
      const storage = nodeFsStateStorage({ dir });
      for (const bad of ["..", ".", ""]) {
        await expect(storage.setItem(bad, "x")).rejects.toThrow(
          /refusing to resolve outside dir/,
        );
        await expect(storage.getItem(bad)).rejects.toThrow(
          /refusing to resolve outside dir/,
        );
        await expect(storage.removeItem(bad)).rejects.toThrow(
          /refusing to resolve outside dir/,
        );
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  it("composes with createStorage + persistSource end-to-end", async () => {
    const dir = await tempDir();
    try {
      const name = "node-fs-persist";
      const storage = createStorage<{ count: number }>(
        () => nodeFsStateStorage({ dir }),
        serovalCodec(),
      )!;

      const source = createMockSource({ count: 0 });
      const persist = persistSource(source, { name, storage });
      await waitForHydration(persist.hasHydrated);

      source.setState(() => ({ count: 7 }));
      await new Promise((resolve) => setTimeout(resolve, 0));

      const stored = await storage.getItem(name);
      expect(stored?.state.count).toBe(7);

      const source2 = createMockSource({ count: 0 });
      const persist2 = persistSource(source2, {
        name,
        storage,
        skipHydration: true,
      });
      await persist2.rehydrate();
      expect(source2.state.count).toBe(7);

      persist.destroy();
      persist2.destroy();
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  /** A folder of its own, which is gone after the test. */
  const inDir = (test: (dir: string) => Promise<void>) => async () => {
    const dir = await tempDir();
    try {
      await test(dir);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  };

  /** What the next start of the program loads, and what `flush()` said before. */
  async function changeTwice(dir: string, flushBetween: boolean) {
    interface State {
      text: string;
      count: number;
    }
    const options = () => ({
      name: "s",
      storage: createJSONStorage<State>(() => nodeFsStateStorage({ dir }))!,
    });
    const source = createMockSource<State>({ text: "", count: 0 });
    const persist = persistSource(source, options());
    await waitForHydration(persist.hasHydrated);
    source.setState(() => ({ text: "x".repeat(5000), count: 0 }));
    if (flushBetween) await persist.flush();
    source.setState(() => ({ text: "short", count: 1 }));
    const flushed = await persist.flush();

    const next = createMockSource<State>({ text: "", count: 0 });
    const persistNext = persistSource(next, options());
    await waitForHydration(persistNext.hasHydrated);
    persist.destroy();
    persistNext.destroy();
    return { flushed, loaded: next.state };
  }

  for (const flushBetween of [false, true]) {
    it(`the next start loads the latest of two changes, ${flushBetween ? "with flush() between them" : "made at once"}`, async () => {
      for (let i = 0; i < 30; i++) {
        await inDir(async (dir) => {
          expect(await changeTwice(dir, flushBetween)).toEqual({
            flushed: true,
            loaded: { text: "short", count: 1 },
          });
        })();
      }
      // Hundreds of real files: a busy machine takes longer than the usual limit.
    }, 30_000);
  }

  it(
    "calls for one name run in their order, also from two storages of one folder",
    inDir(async (dir) => {
      const one = nodeFsStateStorage({ dir });
      const two = nodeFsStateStorage({ dir: join(dir, "x", "..") });
      // The earlier a write is, the longer it takes.
      let pause = 50;
      disk.writeFile = async (...args) => {
        await new Promise((resolve) => setTimeout(resolve, (pause -= 10)));
        await real.writeFile(...args);
      };
      const calls = [
        one.setItem("k", "1"),
        two.setItem("k", "2"),
        one.setItem("k", "3"),
      ];
      expect(await two.getItem("k")).toBe("3");
      calls.push(one.setItem("k", "4"), two.removeItem("k"));
      expect(await one.getItem("k")).toBeNull();
      calls.push(two.removeItem("k"), one.setItem("k", "5"));
      expect(await two.getItem("k")).toBe("5");
      await Promise.all(calls);
      expect(await readdir(dir)).toHaveLength(1);
    }),
  );

  it(
    "calls run in their order when one folder is opened twice, once through a link",
    inDir(async (base) => {
      await realFs.mkdir(join(base, "real"));
      await realFs.symlink(join(base, "real"), join(base, "link"), "junction");
      const one = nodeFsStateStorage({ dir: join(base, "real", "state") });
      const two = nodeFsStateStorage({ dir: join(base, "link", "state") });
      disk.writeFile = async (file, data, options) => {
        if (String(data).startsWith("slow"))
          await new Promise((resolve) => setTimeout(resolve, 20));
        await real.writeFile(file, data, options);
      };
      // The folder doesn't exist at first, and it is deleted and made again.
      for (const _ of [1, 2]) {
        for (const [first, second] of [
          [one, two],
          [two, one],
        ] as const) {
          const calls = [first.setItem("k", "slow"), second.setItem("k", "2")];
          expect(await first.getItem("k")).toBe("2");
          calls.push(first.setItem("k", "slow 3"), second.removeItem("k"));
          expect(await first.getItem("k")).toBeNull();
          await Promise.all(calls);
        }
        await rm(join(base, "real", "state"), { recursive: true });
      }
    }),
  );

  it(
    "a full disk leaves the last good entry and no other file, and the next write runs",
    inDir(async (dir) => {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "good");
      disk.writeFile = async (file, data, options) =>
        (data === "too large" ? fullDisk : real.writeFile)(file, data, options);
      const tooLarge = storage.setItem("k", "too large");
      const removal = storage.removeItem("other");
      const next = storage.setItem("k", "next");
      await expect(tooLarge).rejects.toThrow("ENOSPC");
      await Promise.all([removal, next]);
      expect(await storage.getItem("k")).toBe("next");

      disk.writeFile = fullDisk;
      await expect(storage.setItem("k", "too large")).rejects.toThrow("ENOSPC");
      expect(await storage.getItem("k")).toBe("next");
      expect(await readdir(dir)).toHaveLength(1);
    }),
  );

  it(
    "flush() says false when the latest change didn't fit",
    inDir(async (dir) => {
      const storage = createJSONStorage<{ count: number }>(() =>
        nodeFsStateStorage({ dir }),
      )!;
      const source = createMockSource({ count: 0 });
      const errors: unknown[] = [];
      const persist = persistSource(source, {
        name: "k",
        storage,
        onError: (error) => errors.push(error),
      });
      await waitForHydration(persist.hasHydrated);
      source.setState(() => ({ count: 1 }));
      expect(await persist.flush()).toBe(true);
      disk.writeFile = fullDisk;
      source.setState(() => ({ count: 2 }));
      expect(await persist.flush()).toBe(false);
      expect(errors).toHaveLength(1);
      expect((await storage.getItem("k"))?.state.count).toBe(1);
      persist.destroy();
    }),
  );

  it(
    "another program that reads during a save gets the whole old entry",
    inDir(async (dir) => {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "the old one");
      const file = join(dir, (await readdir(dir))[0]!);
      const seen: string[] = [];
      disk.writeFile = async (path, data, options) => {
        await real.writeFile(path, String(data).slice(0, 3), options);
        seen.push(await readFile(file, "utf8"));
        await real.writeFile(path, data, options);
      };
      await storage.setItem("k", "the new one");
      expect(seen).toEqual(["the old one"]);
      expect(await readFile(file, "utf8")).toBe("the new one");
    }),
  );

  it(
    "a write that hangs holds up no other name",
    inDir(async (dir) => {
      const storage = nodeFsStateStorage({ dir });
      let release = () => {};
      const hangs = new Promise<void>((resolve) => (release = resolve));
      disk.writeFile = async (file, data, options) => {
        if (data === "slow") await hangs;
        await real.writeFile(file, data, options);
      };
      const slow = storage.setItem("a", "slow");
      await storage.setItem("b", "fast");
      expect(await storage.getItem("b")).toBe("fast");
      await storage.removeItem("b");
      release();
      await slow;
      expect(await storage.getItem("a")).toBe("slow");
    }),
  );

  it(
    "waits for a file that somebody else has open, as on Windows, and gives up at some point",
    inDir(async (dir) => {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "old");
      let refusals = 3;
      disk.rename = async (...args) => {
        if (refusals-- > 0) throw failure("EPERM");
        await real.rename(...args);
      };
      await storage.setItem("k", "new");
      expect(await storage.getItem("k")).toBe("new");

      refusals = Infinity;
      await expect(storage.setItem("k", "newer")).rejects.toThrow("EPERM");
      expect(await storage.getItem("k")).toBe("new");
      expect(await readdir(dir)).toHaveLength(1);
    }),
  );

  it(
    "the first write deletes what a crash left behind, and nothing else",
    inDir(async (dir) => {
      const crashed = ".persist-1f0c.tmp";
      const running = ".persist-2a7b.tmp";
      const foreign = "notes.tmp";
      const yesterday = new Date(Date.now() - 24 * 60 * 60 * 1000);
      for (const file of [crashed, running, foreign])
        await real.writeFile(join(dir, file), "half");
      for (const file of [crashed, foreign])
        await utimes(join(dir, file), yesterday, yesterday);
      await nodeFsStateStorage({ dir }).setItem("k", "v");
      const files = await readdir(dir);
      expect(files).toHaveLength(3);
      expect(files).toContain(running);
      expect(files).toContain(foreign);
    }),
  );

  it.skipIf(process.platform === "win32")(
    "a file that only its owner may read stays that way",
    inDir(async (dir) => {
      const storage = nodeFsStateStorage({ dir });
      await storage.setItem("k", "secret");
      const file = join(dir, (await readdir(dir))[0]!);
      await chmod(file, 0o600);
      await storage.setItem("k", "another secret");
      expect((await stat(file)).mode & 0o777).toBe(0o600);
    }),
  );

  itImportsOnlyFromCore(new URL("./node-fs.ts", import.meta.url));
});
