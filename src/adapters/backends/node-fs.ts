// Node fs storage backend — no peer dep (node:fs is a Node built-in). One file per key; for server/SSR/CLI.
import { randomUUID } from "node:crypto";
import { realpathSync } from "node:fs";
import {
  chmod,
  chown,
  mkdir,
  readdir,
  readFile,
  rename,
  rm,
  stat,
  unlink,
  writeFile,
} from "node:fs/promises";
import { basename, dirname, join, resolve } from "node:path";

import type { StateStorage } from "../../core/persist-core";

export interface NodeFsStorageOptions {
  /** Directory holding one file per persisted key (created lazily on first write). */
  dir: string;
}

// djb2 — a short, dependency-free hash. Appended to the sanitized filename so
// distinct keys that sanitize to the same segment (e.g. `app:prefs` and
// `app_prefs`) don't collide on one file. Not cryptographic; sufficient for
// app-defined store names.
const hashKey = (s: string): string => {
  let h = 5381;
  for (let i = 0; i < s.length; i++) h = (h * 33) ^ s.charCodeAt(i);
  return (h >>> 0).toString(16);
};

/**
 * The latest write or removal of each file that isn't over yet. By its real path and for
 * the whole program, as an app may open one folder twice.
 */
const lines = new Map<string, Promise<void>>();

/**
 * Two paths can lead to one folder, through a link. A folder that isn't there yet has the
 * name it will get. It answers at once, so the calls stay in the order they were made.
 */
const realPath = (path: string): string => {
  try {
    return realpathSync.native(path);
  } catch {
    const parent = dirname(path);
    return parent === path ? path : join(realPath(parent), basename(path));
  }
};
const lineOf = (path: string): string =>
  join(realPath(dirname(path)), basename(path));

/** Runs after the calls for this file that came before, also when one of them fails. */
const inLine = (path: string, run: () => Promise<void>): Promise<void> => {
  const line = lineOf(path);
  const call = (lines.get(line) ?? Promise.resolve()).then(run);
  const mine = call
    .catch(() => {})
    .then(() => {
      if (lines.get(line) === mine) lines.delete(line);
    });
  lines.set(line, mine);
  return call;
};

/** Windows refuses to replace or delete a file while another program has it open. */
const IN_USE = new Set(["EPERM", "EACCES", "EBUSY"]);

/** Tries again for about half a second while the file is in use. */
const patiently = async (run: () => Promise<void>): Promise<void> => {
  for (let pause = 10; ; pause *= 2) {
    try {
      return await run();
    } catch (err) {
      const { code = "" } = err as NodeJS.ErrnoException;
      if (!IN_USE.has(code) || pause > 320) throw err;
      await new Promise((done) => setTimeout(done, pause));
    }
  }
};

// Never the name of an entry: those end with a hash, and `tmp` is none.
const TEMPORARY = /^\.persist-[\da-f-]+\.tmp$/;
/** No write takes this long, so an older file is from a program that crashed. */
const ABANDONED_MS = 60 * 60 * 1000;

const tidied = new Set<string>();
/** Once for each folder. Only a courtesy, so whatever goes wrong here is nobody's problem. */
const tidy = async (dir: string): Promise<void> => {
  if (tidied.has(dir)) return;
  tidied.add(dir);
  const files = await readdir(dir).catch(() => []);
  for (const file of files) {
    if (!TEMPORARY.test(file)) continue;
    const path = join(dir, file);
    const age = await stat(path).then(
      ({ mtimeMs }) => Date.now() - mtimeMs,
      () => 0,
    );
    if (age > ABANDONED_MS) await unlink(path).catch(() => {});
  }
};

/** The new text goes to a file of its own first, so that `path` always has a whole entry. */
const replaceFile = async (path: string, value: string): Promise<void> => {
  const temporary = join(dirname(path), `.persist-${randomUUID()}.tmp`);
  // Whoever may read the entry stays the same. A new file has the defaults.
  const old = await stat(path).catch(() => undefined);
  const mode = old && old.mode & 0o777;
  try {
    await writeFile(temporary, value, { encoding: "utf8", mode });
    if (old) {
      // Where that isn't allowed or not known, the file is at least never more open.
      await chown(temporary, old.uid, old.gid).catch(() => {});
      await chmod(temporary, mode!).catch(() => {});
    }
    await patiently(() => rename(temporary, path));
  } catch (err) {
    await rm(temporary, { force: true }).catch(() => {});
    throw err;
  }
};

/**
 * Node `fs` storage backend — one file per key under `dir` (async `fs.promises`).
 * Keys are sanitized to filename-safe segments (`app:prefs:v1` → `app_prefs_v1`).
 * Calls for one key run in their order, and a write replaces the file only when all of
 * the new text is there, so one that fails leaves the last good entry.
 * Compose with `createStorage(() => nodeFsStateStorage({ dir }), codec)`.
 *
 * @example
 * ```ts
 * import { createStorage } from "@stainless-code/persist";
 * import { serovalCodec } from "@stainless-code/persist/codecs/seroval";
 * import { nodeFsStateStorage } from "@stainless-code/persist/backends/node-fs";
 *
 * const storage = createStorage<Prefs>(() => nodeFsStateStorage({ dir: "./.persist" }), serovalCodec());
 * ```
 */
export function nodeFsStateStorage(
  options: NodeFsStorageOptions,
): StateStorage<string> {
  const { dir } = options;

  const pathFor = (name: string) => {
    const safe = name.replace(/[^a-zA-Z0-9._-]/g, "_");
    // `.` survives the sanitizer, so `name === ".."` / `"."` would resolve
    // outside `dir` (parent / self). Refuse rather than EISDIR at I/O time.
    if (safe === ".." || safe === "." || safe === "") {
      throw new Error(
        `[nodeFsStateStorage] key "${name}" sanitizes to "${safe}" — refusing to resolve outside dir`,
      );
    }
    // Whole, as a call that waits must not follow the program into another folder.
    return join(resolve(dir), `${safe}.${hashKey(name)}`);
  };

  return {
    getItem: async (name) => {
      const path = pathFor(name);
      await lines.get(lineOf(path));
      try {
        return await readFile(path, "utf8");
      } catch (err) {
        // Missing key → null. Other failures (EACCES, EISDIR, disk) must
        // surface — swallowing them would mask real I/O problems as "no data".
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return null;
        throw err;
      }
    },
    setItem: async (name, value) => {
      const path = pathFor(name);
      const folder = dirname(path);
      await inLine(path, async () => {
        await mkdir(folder, { recursive: true });
        await tidy(folder);
        await replaceFile(path, value);
      });
    },
    removeItem: async (name) => {
      const path = pathFor(name);
      try {
        await inLine(path, () => patiently(() => unlink(path)));
      } catch (err) {
        // Idempotent: a missing file is nothing to remove. Other failures
        // (permissions, etc.) rethrow — the caller's write/remove contract
        // shouldn't silently swallow them.
        if ((err as NodeJS.ErrnoException).code === "ENOENT") return;
        throw err;
      }
    },
  };
}
