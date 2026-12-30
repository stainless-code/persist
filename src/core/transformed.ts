import type { StateStorage } from "./persist-core";

/** The calls for one name that are still encrypting or compressing, or wait for those. */
interface Line {
  /** Ends when the latest of them has reached the storage below. */
  last?: Promise<void>;
  removals: number;
}
/** By the storage at the bottom, as an app may put several of these around the same one. */
const linesOf = new WeakMap<StateStorage<string>, Map<string, Line>>();

/**
 * A storage whose texts go through `encode` and `decode`, which take a moment. The calls
 * for one name reach `backend` in the order they came in. After that, the order is up to
 * `backend`, so one that never answers holds up nothing here. Only a removal doesn't
 * wait: the page may be left right after it.
 */
export function transformStorage(
  backend: StateStorage<string>,
  encode: (text: string) => Promise<string>,
  decode: (raw: string) => Promise<string>,
): StateStorage<string> {
  const lines = linesOf.get(backend) ?? new Map<string, Line>();
  linesOf.set(backend, lines);

  const lineOf = (name: string): Line => {
    const line = lines.get(name) ?? { removals: 0 };
    lines.set(name, line);
    return line;
  };

  /** `prepare` returns the call. Nobody in the line waits for its answer. */
  const inLine = async <T>(
    name: string,
    prepare: () => Promise<() => T> | (() => T),
    line = lineOf(name),
  ): Promise<Awaited<T>> => {
    const before = line.last;
    const call = (async () => {
      await before;
      return { answer: (await prepare())() };
    })();
    const mine = call.then(
      () => {},
      () => {},
    );
    line.last = mine;
    void mine.then(() => {
      if (line.last === mine) lines.delete(name);
    });
    const { answer } = await call;
    return await answer;
  };

  const storage: StateStorage<string> = {
    getItem: async (name) => {
      // At once if it can, so that a removal after it doesn't change the answer.
      const raw = await (lines.has(name)
        ? inLine(name, () => () => backend.getItem(name))
        : backend.getItem(name));
      return raw == null ? null : decode(raw);
    },
    setItem: (name, value) => {
      const line = lineOf(name);
      const { removals } = line;
      const save = async () => {
        const raw = await encode(value);
        return () =>
          line.removals === removals ? backend.setItem(name, raw) : undefined;
      };
      return inLine(name, save, line);
    },
    removeItem: (name) => {
      const removal = backend.removeItem(name);
      const line = lines.get(name);
      if (line) line.removals++;
      return removal;
    },
  };
  linesOf.set(storage, lines);
  return storage;
}
