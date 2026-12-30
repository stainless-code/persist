import { proxy } from "valtio/vanilla";

import { persistProxy } from "../adapters/sources/valtio";
import { createBroadcastCrossTab } from "../adapters/transport/crosstab";
import {
  createStorage,
  identityCodec,
  jsonCodec,
  persistSource,
} from "../core/persist-core";
import type {
  PersistApi,
  PersistOptions,
  PersistStorage,
  StateStorage,
} from "../core/persist-core";
import { transformStorage } from "../core/transformed";
import { createMockSource } from "./mock-source";

/**
 * A device with one storage and up to two open tabs, for `laws.test.ts`. The core, the
 * coding, the channel and the source of Valtio are the real ones. The storage below them,
 * the clock and the news between tabs belong to the test, so nothing moves by itself, and
 * a history does the same each time. Test-only; not shipped in `dist/`.
 */
interface State {
  a: number;
  b: number;
  /** Isn't saved, like an open menu. */
  menu: number;
}
export type Slice = Partial<State>;
/** `null` for no entry, and `other` for one that this version can't use as it is. */
export type Entry = Slice | null | { other: Slice | "broken" };

export interface Setup {
  /** Tells a change at once, changes its state in place, or is Valtio, which tells later. */
  store: "at once" | "in place" | "Valtio";
  /** `coded` is what the encrypted and the compressed storage do, `twice` is both. */
  storage: "text" | "slow" | "objects" | "coded" | "coded twice" | "none";
  /** `old and new`: the second tab has a newer version of the app. */
  tabs: "one" | "two" | "old and new";
  /** `a` and `b` in one entry, or in one each. */
  parts: 1 | 2;
  entry: "none" | "saved" | "other version" | "broken";
  migrate: "no" | "at once" | "slow";
  throttleMs?: number;
  /** `skipPersist` for the defaults, and the guide's reset when another tab removes them. */
  skipsDefaults: boolean;
  /** The app's `skipPersist` throws while `a` is 3. */
  isFragile?: boolean;
  /** The app changes something that is saved when Persist calls it here, a few times. */
  reactsTo?: "loading" | "loaded" | "status" | "error";
}

/** What passes after an action: `all` is every microtask that needs no answer. */
type Passes = "nothing" | "a tick" | "all";
export type Action = { tab: 0 | 1; passes: Passes } & (
  | { do: "set"; field: keyof State; to: number }
  | { do: "flush" | "clear" | "rehydrate" }
  | { do: "fail a write" | "fail a read" }
  /** Lets go of the store, and attaches it for this user, empty or as it is. */
  | { do: "attach"; user: 0 | 1; empty: boolean }
  | { do: "destroy" }
  /** One thing that is on its way arrives: an answer, a text, or news for a tab. */
  | { do: "arrive"; which: number }
  | { do: "wait"; ms: number }
  /** Everything arrives. */
  | { do: "rest" }
);

/** Everything a law may look at. `at` is the instance that `persistSource` has returned. */
export type Fact =
  | { is: "action"; action: Action }
  | {
      is: "attached";
      at: number;
      tab: number;
      name: string;
      keys: (keyof State)[];
      entry: Entry;
    }
  | {
      is: "changed";
      tab: number;
      before: State;
      state: State;
      isReset: boolean;
    }
  | {
      is:
        | "outdated"
        | "cleared"
        | "told"
        | "failed"
        | "missed"
        | "unread"
        | "faulty";
      at: number;
    }
  /** What `hasHydrated()` says when `onHydrate` and `onFinishHydration` call. */
  | { is: "loading" | "loaded"; at: number; isReady: boolean }
  | { is: "read"; at: number; isNewer: boolean }
  | { is: "merged"; at: number }
  /**
   * A tab loads again, because the app or the news of another tab wants it. `entry` is what
   * that other tab has saved.
   */
  | { is: "heard"; tab: number; name: string; entry?: Entry }
  | { is: "write"; at: number; slice: Entry; isMigration: boolean }
  | { is: "destroyed"; at: number }
  /** What `flush()` says, unless something has changed since it was called. */
  | { is: "flushed"; at: number; isSaved: boolean; slice: Slice; entry: Entry }
  | {
      is: "seen";
      at: number;
      slice: Slice;
      entry: Entry;
      status: string;
      isReady: boolean;
    }
  | { is: "rest"; entries: Record<string, Entry> }
  | { is: "broken"; law: "throws" | "ends" | "reads" | "silent"; why: string };

const DEFAULTS: State = { a: 0, b: 0, menu: 0 };
export const isDefault = (slice: object) =>
  Object.values(slice).every((value) => value === 0);

/** Lets everything run that waits for no answer. */
const run = async () => {
  for (let i = 0; i < 2; i++)
    await new Promise<void>((resolve) => void setImmediate(resolve));
};

/** `setTimeout` and `Date.now` go on only with `pass`. */
function takeClock() {
  const real = { setTimeout, clearTimeout, now: Date.now };
  const timers = new Map<number, { at: number; ring: () => void }>();
  let now = 1_000_000;
  let last = 0;
  globalThis.setTimeout = ((ring: () => void, ms = 0) => {
    timers.set(++last, { at: now + ms, ring });
    return last;
  }) as never;
  globalThis.clearTimeout = ((id: number) => void timers.delete(id)) as never;
  Date.now = () => now;
  return {
    timers,
    /** Later for `Date.now`. A timer rings only in a task of its own. */
    tick: () => void now++,
    pass(ms: number) {
      now += ms;
      for (const [id, { at, ring }] of timers)
        if (at <= now && timers.delete(id)) ring();
    },
    giveBack() {
      Object.assign(globalThis, {
        setTimeout: real.setTimeout,
        clearTimeout: real.clearTimeout,
      });
      Date.now = real.now;
    },
  };
}

function makeStore(kind: Setup["store"]) {
  if (kind === "Valtio") {
    const state = proxy({ ...DEFAULTS });
    return {
      get: () => ({ ...state }),
      set: (fields: Slice) => void Object.assign(state, fields),
      persist: (options: PersistOptions<State, Slice>) =>
        persistProxy(state, options),
    };
  }
  const source = createMockSource<State>({ ...DEFAULTS });
  const { setState } = source;
  if (kind === "in place")
    source.setState = (update) =>
      setState((state) => Object.assign(state, update(state)));
  return {
    get: () => ({ ...source.getState() }),
    set: (fields: Slice) =>
      source.setState((state) => ({ ...state, ...fields })),
    persist: (options: PersistOptions<State, Slice>) =>
      persistSource(source, options),
  };
}

export async function play(
  setup: Setup,
  actions: readonly Action[],
): Promise<Fact[]> {
  const facts: Fact[] = [];
  const tell = (fact: Fact) => void facts.push(fact);
  const clock = takeClock();
  const disk = new Map<string, unknown>();
  const answers: (() => void)[] = [];
  const texts: (() => void)[] = [];
  const news: (() => void)[] = [];
  const isSlow = !["text", "coded"].includes(setup.storage);
  const depth = { coded: 1, "coded twice": 2 }[setup.storage as "coded"] ?? 0;
  const hasChannel = setup.tabs !== "one" && setup.storage !== "text";
  const versionOf = (tab: number) =>
    setup.tabs === "old and new" ? 1 + tab : 1;
  let instances = 0;
  const failing = { write: 0, read: 0 };
  const failIfAsked = (what: keyof typeof failing) => {
    if (failing[what] > 0 && failing[what]--) throw new Error(`no ${what}`);
  };

  const read = (raw: unknown, tab: number): Entry => {
    if (raw == null) return null;
    try {
      const { state, version } =
        typeof raw === "string"
          ? JSON.parse(raw.replace(/^#*/, ""))
          : (raw as any);
      return version === versionOf(tab) ? state : { other: state };
    } catch {
      return { other: "broken" };
    }
  };

  const isNewer = (raw: unknown, tab: number): boolean => {
    try {
      const entry =
        typeof raw === "string" ? JSON.parse(raw.replace(/^#*/, "")) : raw;
      return entry.version > versionOf(tab);
    } catch {
      return false; // None, or a broken one.
    }
  };

  // One line for all answers, as IndexedDB has. A text is coded in its own time.
  const answer = <T>(work: () => T): T | Promise<T> =>
    isSlow
      ? new Promise((resolve, reject) =>
          answers.push(() => {
            try {
              resolve(work());
            } catch (error) {
              reject(error as Error);
            }
          }),
        )
      : work();
  const code = (text: string) =>
    new Promise<string>((resolve) => texts.push(() => resolve(text)));

  // Each tab hears of the others later, and in order.
  const tabs: ReturnType<typeof open>[] = [];
  const hearers = new Set<{
    tab: number;
    name?: string;
    hear: (event: any) => void;
  }>();
  const toOthers = (
    tab: number,
    event: { key: string; newValue: string | null },
    channel?: string,
  ) => {
    for (const other of hearers)
      if (other.tab !== tab && other.name === channel)
        news.push(() => {
          if (!hearers.has(other)) return;
          // A removal is the reset of the app then, and no load.
          if (event.newValue !== null || !setup.skipsDefaults)
            tell({
              is: "heard",
              tab: other.tab,
              name: event.key,
              entry: read(disk.get(event.key), other.tab),
            });
          other.hear(channel === undefined ? event : { data: event });
        });
  };
  /** What a tab hears: storage events, or the messages of the channel called `name`. */
  const makeTarget = (tab: number, name?: string) => {
    const mine = new Map<unknown, Parameters<typeof hearers.add>[0]>();
    return {
      addEventListener(type: string, hear: (event: any) => void) {
        if (type === "focus") return;
        mine.set(hear, { tab, name, hear });
        hearers.add(mine.get(hear)!);
      },
      removeEventListener: (_: string, hear: unknown) =>
        void hearers.delete(mine.get(hear)!),
      postMessage: (event: any) => toOthers(tab, event, name),
      close() {},
    };
  };
  /** Sets a global for as long as `work` takes. */
  const having = <T>(name: string, value: unknown, work: () => T): T => {
    const before = Object.getOwnPropertyDescriptor(globalThis, name);
    Object.defineProperty(globalThis, name, { value, configurable: true });
    try {
      return work();
    } finally {
      if (before) Object.defineProperty(globalThis, name, before);
      else delete (globalThis as any)[name];
    }
  };

  function open(tab: number) {
    const bottom: StateStorage<any> = {
      getItem: (name) =>
        answer(() => {
          failIfAsked("read");
          return structuredClone(disk.get(name)) ?? null;
        }),
      setItem: (name, value) =>
        answer(() => {
          failIfAsked("write");
          disk.set(name, structuredClone(value));
          if (!hasChannel) toOthers(tab, { key: name, newValue: "1" });
        }),
      removeItem: (name) =>
        answer(() => {
          if (disk.delete(name) && !hasChannel)
            toOthers(tab, { key: name, newValue: null });
        }),
    };
    let storage = bottom;
    for (let i = 0; i < depth; i++)
      storage = transformStorage(
        storage,
        (text) => code(`#${text}`),
        (text) => code(text.slice(1)),
      );
    return { id: tab, storage, ...makeStore(setup.store), live: [] as Live[] };
  }
  interface Live {
    at: number;
    name: string;
    keys: (keyof State)[];
    api: PersistApi<State, Slice>;
    end: () => void;
  }

  const sliceOf = (tab: (typeof tabs)[0], keys: (keyof State)[]): Slice => {
    const state = tab.get();
    return Object.fromEntries(keys.map((key) => [key, state[key]]));
  };
  const change = (tab: (typeof tabs)[0], fields: Slice, isReset = false) => {
    const before = tab.get();
    tell({
      is: "changed",
      tab: tab.id,
      before,
      state: { ...before, ...fields },
      isReset,
    });
    try {
      tab.set(fields);
    } catch {
      tell({ is: "broken", law: "throws", why: "a change of the store threw" });
    }
  };

  const attach = (
    tab: (typeof tabs)[0],
    keys: (keyof State)[],
    user: 0 | 1,
  ) => {
    const at = instances++;
    const name = `${keys.join("")}:${user}`;
    let isMigration = false;
    let isInCall = true;
    let isBusy = false;
    let reactions = 0;
    const react = (what: Setup["reactsTo"]) => {
      // Inside of an own call of the app, nobody could tell which of the two came first.
      const isOwnCall = isInCall || isBusy;
      if (setup.reactsTo !== what || isOwnCall || reactions === 3) return;
      change(tab, { [keys[0]!]: ++reactions });
    };
    const write = (raw: unknown) => {
      tell({ is: "write", at, slice: read(raw, tab.id), isMigration });
      // It writes once. A second read doesn't tell when it is over.
      isMigration = false;
    };
    const noting = (is: "failed" | "unread", call: () => any) => {
      const fail = (error: unknown) => {
        tell({ is, at });
        throw error;
      };
      try {
        const result = call();
        return result instanceof Promise ? result.catch(fail) : result;
      } catch (error) {
        return fail(error);
      }
    };
    const storage: StateStorage<any> = {
      getItem(itsName) {
        const isRead = <T>(raw: T): T => {
          // An answer that was overtaken may bring what is gone by now.
          const isThere = isNewer(disk.get(itsName), tab.id);
          tell({ is: "read", at, isNewer: isThere && isNewer(raw, tab.id) });
          return raw;
        };
        const raw = noting("unread", () => tab.storage.getItem(itsName));
        return raw instanceof Promise ? raw.then(isRead) : isRead(raw);
      },
      setItem(itsName, value) {
        write(value);
        return noting("failed", () => tab.storage.setItem(itsName, value));
      },
      removeItem: (itsName) => {
        if (!isInCall) write(null);
        return tab.storage.removeItem(itsName);
      },
    };
    let stored: PersistStorage<Slice> = createStorage(
      () => storage,
      setup.storage === "objects" ? identityCodec<Slice>() : jsonCodec<Slice>(),
    )!;
    const channel =
      hasChannel &&
      having(
        "BroadcastChannel",
        function (channelName: string) {
          return makeTarget(tab.id, channelName);
        },
        () => createBroadcastCrossTab<Slice>({ channelName: name })!,
      );
    if (channel) stored = channel.wrap(stored);
    tell({
      is: "attached",
      at,
      tab: tab.id,
      name,
      keys,
      entry: read(disk.get(name), tab.id),
    });
    const options: PersistOptions<State, Slice> = {
      name,
      storage: setup.storage === "none" ? undefined : stored,
      version: versionOf(tab.id),
      throttleMs: setup.throttleMs,
      partialize: (state) => {
        // Nothing runs again because of what is read in Valtio.
        if (isInCall && setup.store !== "Valtio")
          tell({
            is: "broken",
            law: "reads",
            why: "the store is read inside the call",
          });
        return Object.fromEntries(keys.map((key) => [key, state[key]]));
      },
      migrate:
        setup.migrate === "no"
          ? undefined
          : (old) => {
              isMigration = true;
              const done = () => old as Slice;
              return setup.migrate === "at once" ? done() : code("").then(done);
            },
      merge(saved, state) {
        tell({ is: "merged", at });
        return { ...state, ...(saved as Slice) };
      },
      onError(error) {
        tell({ is: "told", at });
        // Only a load tells it. A look that fails says nothing.
        if ((error as Error).message === "no read") tell({ is: "missed", at });
        react("error");
      },
      onOutdated: () => tell({ is: "outdated", at }),
      crossTab: hasChannel || setup.tabs === "two",
      ...(channel && { crossTabEventTarget: channel.crossTabEventTarget }),
      ...((setup.skipsDefaults || setup.isFragile) && {
        skipPersist(slice: Slice) {
          if (setup.isFragile && slice.a === 3) {
            tell({ is: "faulty", at });
            throw new Error("a fault of the app");
          }
          return setup.skipsDefaults && isDefault(slice);
        },
      }),
      ...(setup.skipsDefaults && {
        onCrossTabRemove: () =>
          change(tab, Object.fromEntries(keys.map((key) => [key, 0])), true),
      }),
    };
    const api = having("window", makeTarget(tab.id), () =>
      tab.persist(options),
    );
    isInCall = false;
    const tellLoading = () =>
      tell({ is: "loading", at, isReady: api.hasHydrated() });
    tellLoading();
    api.onHydrate(() => {
      tellLoading();
      react("loading");
    });
    api.onSaveStatus(() => react("status"));
    api.onFinishHydration(() => {
      isMigration = false;
      tell({ is: "loaded", at, isReady: api.hasHydrated() });
      react("loaded");
    });
    /** Whatever the app's own code throws. */
    const finish = (what: string, work: () => void) => {
      try {
        work();
      } catch {
        tell({ is: "broken", law: "ends", why: `${what} threw` });
      }
    };
    const end = () => {
      tell({ is: "destroyed", at });
      isBusy = true;
      finish("destroy()", api.destroy);
      if (channel) channel.close();
    };
    const clearStorage = () => {
      isInCall = true;
      finish("clearStorage()", () => void api.clearStorage());
      isInCall = false;
      tell({ is: "cleared", at });
    };
    const rehydrate = () => {
      isBusy = true;
      void api.rehydrate();
      isBusy = false;
    };
    const mine = { ...api, clearStorage, rehydrate };
    tab.live.push({ at, name, keys, api: mine, end });
  };
  const attachAll = (tab: (typeof tabs)[0], user: 0 | 1) => {
    if (setup.parts === 1) return attach(tab, ["a", "b"], user);
    attach(tab, ["a"], user);
    attach(tab, ["b"], user);
  };

  const look = () => {
    for (const tab of tabs)
      for (const { at, name, keys, api } of tab.live)
        tell({
          is: "seen",
          at,
          slice: sliceOf(tab, keys),
          entry: read(disk.get(name), tab.id),
          status: api.getSaveStatus(),
          isReady: api.hasHydrated(),
        });
  };
  const rest = async () => {
    for (let steps = 0; steps < 500; steps++) {
      await run();
      clock.pass(1);
      await run();
      const next = texts.shift() ?? answers.shift() ?? news.shift();
      if (next) next();
      else if (clock.timers.size > 0) clock.pass(50);
      else {
        look();
        const entries = [...disk].map(([name, raw]) => [name, read(raw, 0)]);
        return tell({ is: "rest", entries: Object.fromEntries(entries) });
      }
    }
    tell({ is: "broken", law: "silent", why: "still busy after 500 steps" });
  };

  const act = (action: Action) => {
    const tab = tabs[action.tab % tabs.length]!;
    switch (action.do) {
      case "set": {
        return change(tab, { [action.field]: action.to });
      }
      case "flush": {
        for (const { at, name, keys, api } of tab.live) {
          const since = facts.length;
          void api.flush().then((isSaved) => {
            if (facts.slice(since).some(({ is }) => is === "changed")) return;
            tell({
              is: "flushed",
              at,
              isSaved,
              slice: sliceOf(tab, keys),
              entry: read(disk.get(name), tab.id),
            });
          });
        }
        return;
      }
      case "clear": {
        for (const { api } of tab.live) void api.clearStorage();
        return;
      }
      case "rehydrate": {
        for (const { api, name } of tab.live) {
          tell({ is: "heard", tab: tab.id, name });
          void api.rehydrate();
        }
        return;
      }
      case "destroy": {
        for (const { end } of tab.live.splice(0)) end();
        return;
      }
      case "attach": {
        for (const { end } of tab.live.splice(0)) end();
        if (action.empty) change(tab, DEFAULTS);
        return attachAll(tab, action.user);
      }
      case "fail a read": {
        failing.read++;
        return;
      }
      case "fail a write": {
        failing.write++;
        return;
      }
      case "arrive": {
        // Texts come in any order. Answers and news keep theirs.
        const lines = [...texts.keys()].map(
          (i) => () => texts.splice(i, 1)[0]!(),
        );
        if (answers.length > 0) lines.push(() => answers.shift()!());
        if (news.length > 0) lines.push(() => news.shift()!());
        return lines[action.which % lines.length]?.();
      }
      case "wait": {
        return clock.pass(action.ms);
      }
      default:
    }
  };

  try {
    // An object is never half of a text.
    if (
      setup.entry !== "none" &&
      setup.storage !== "none" &&
      !(setup.entry === "broken" && setup.storage === "objects")
    )
      for (const key of setup.parts === 1 ? ["ab"] : ["a", "b"]) {
        const state = Object.fromEntries([...key].map((field) => [field, 9]));
        const version = setup.entry === "other version" ? 0 : 1;
        const entry = { state, version, timestamp: 1 };
        const text = setup.entry === "broken" ? "{" : JSON.stringify(entry);
        disk.set(
          `${key}:0`,
          setup.storage === "objects" ? entry : "#".repeat(depth) + text,
        );
      }
    for (let i = 0; i < (setup.tabs === "one" ? 1 : 2); i++) {
      tabs.push(open(i));
      attachAll(tabs[i]!, 0);
    }
    for (const action of [...actions, { do: "rest" } as Action]) {
      tell({ is: "action", action });
      // No two actions are in the same millisecond.
      clock.tick();
      // A timer, an answer and news are tasks: each microtask that waits comes before them.
      if (action.do === "wait" || action.do === "arrive") await run();
      act(action);
      if (action.do === "rest") await rest();
      else if (action.passes === "a tick") await Promise.resolve();
      else if (action.passes === "all") {
        await run();
        look();
      }
    }
    return facts;
  } finally {
    clock.giveBack();
  }
}
