import type {
  InspectedStore,
  InspectEvent,
  InspectHub,
  PersistStorage,
  StorageValue,
} from "@stainless-code/persist";

import { compare, copyOf, isAction, isBag, kindOf, show } from "./compare";
import type { Row } from "./compare";

/** What the storage does: as always, or as if something was wrong with it. */
export type Mode = "works" | "full" | "blocked";

/**
 * `failed` is lost after a reload, `partly` comes back, but not as it was. `unsure`: it
 * depends on the state of the start, and nobody knows that one.
 */
type State = "safe" | "waiting" | "partly" | "failed" | "empty" | "unsure";

/** One store, as the panel shows it. */
export interface Look {
  id: string;
  name: string;
  store: InspectedStore;
  state: State;
  /** In a few words, for the list. */
  short: string;
  /** In a sentence. */
  long: string;
  rows: Row[];
  /** What the storage has, in the form it was read. */
  saved?: StorageValue<unknown>;
  /** Of the text in `localStorage` or `sessionStorage`. No other storage can tell. */
  bytes?: number;
  place: string;
  /** What the holes of its ring are made from. */
  print: string;
  /** How many stores have this name. */
  copies: number;
}

interface Found {
  saved?: StorageValue<unknown>;
  bytes?: number;
  /** There is something, but it can't be read. */
  isBroken?: boolean;
}

export interface Desk {
  looks: () => Look[];
  log: () => InspectEvent[];
  mode: () => Mode;
  pretend: (mode: Mode) => void;
  /** Returns whether it is gone. */
  remove: (look: Look) => Promise<boolean>;
  /** The way back from {@link Desk.remove}, unless something newer was saved since. */
  restore: (look: Look) => Promise<void>;
  /** Calls `onChange` until the returned function is called. Reads nothing before. */
  watch: (onChange: () => void) => () => void;
}

const KEY = Symbol.for("@stainless-code/persist/inspect/1");
/** Many changes in a moment are read once. */
const PAUSE = 40;
/** For what no event tells, such as a change by hand in the tools of the browser. */
const EVERY = 5000;
const LOG_LENGTH = 200;
/** This many refused writes at once are a `retryWrite` that makes its state smaller. */
const REFUSALS = 25;
const AT_ONCE = 100;

const getHub = (): InspectHub => {
  const world = globalThis as { [key: symbol]: InspectHub | undefined };
  return (world[KEY] ??= {
    stores: new Set(),
    log: [],
    listeners: new Set(),
    looking: 0,
  });
};

const reasonOf = (error: unknown): string => {
  if (typeof error !== "object" || error === null) return String(error);
  const { message, name } = error as Partial<Error>;
  if (name === "QuotaExceededError") return "the storage is full";
  if (name === "SecurityError") return "the browser blocks the storage";
  return message || String(error);
};

const refusal = (mode: Mode) =>
  mode === "full"
    ? new DOMException("Pretended by the devtools", "QuotaExceededError")
    : new DOMException("Pretended by the devtools", "SecurityError");

const placeOf = (raw: unknown): string => {
  // Reading the global throws where the browser blocks it.
  try {
    if (raw === localStorage) return "localStorage";
    if (raw === sessionStorage) return "sessionStorage";
  } catch {}
  return "the storage of this store";
};

const textOf = (value: unknown): string => {
  try {
    return JSON.stringify(value) ?? "";
  } catch {
    // It contains itself, or a number JSON doesn't know.
    return String(value);
  }
};

const plural = (count: number, one: string, many: string) =>
  `${count} ${count === 1 ? one : many}`;

const attempt = <T>(read: () => T): T | undefined => {
  try {
    return read();
  } catch {
    // A function of the app, which didn't expect this state.
    return undefined;
  }
};

export function createDesk(hub: InspectHub = getHub()): Desk {
  let mode: Mode = "works";
  let looks: Look[] = [];
  let timer: ReturnType<typeof setTimeout> | undefined;
  let round = 0;
  /** A store with a lot in it is read less often, so that the app stays quick. */
  let cost = 0;
  let stopWatching = () => {};
  const watchers = new Set<() => void>();
  const places = new WeakMap<object, number>();
  let placeCount = 0;
  /** They were created while the storage was blocked, so they have only their defaults. */
  const unloaded = new WeakSet<InspectedStore>();
  const removed = new WeakMap<
    Look,
    { from: PersistStorage<unknown> | undefined; saves: number }
  >();
  /** From the storage that refuses to the real one behind it. */
  const real = new WeakMap<object, PersistStorage<unknown>>();
  const sources = new Map<InspectedStore, () => void>();

  const note = (name: string, what: string) => {
    const last = hub.log.at(-1);
    if (last?.name === name && last.what === what) {
      last.times++;
      last.at = Date.now();
    } else {
      hub.log.push({ at: Date.now(), name, what, times: 1 });
      if (hub.log.length > LOG_LENGTH) hub.log.shift();
    }
    schedule();
  };

  const living = (): InspectedStore[] => {
    const stores: InspectedStore[] = [];
    for (const entry of hub.stores) {
      const store = entry.deref();
      if (store) stores.push(store);
      else hub.stores.delete(entry);
    }
    return stores;
  };

  const storageOf = (store: InspectedStore) => {
    const storage = store.getStorage();
    return storage && (real.get(storage) ?? storage);
  };

  /**
   * After a hot reload, the old copy of a store is still there. The newest one is the
   * one of the app.
   */
  const newest = () => {
    const found = new Map<string, { store: InspectedStore; copies: number }>();
    for (const store of living()) {
      const storage = storageOf(store);
      const raw = storage?.raw;
      const place = typeof raw === "object" && raw !== null ? raw : storage;
      if (place && !places.has(place)) places.set(place, ++placeCount);
      const number = place ? places.get(place) : 0;
      const id = `${number}:${store.api.getOptions().name}`;
      const copies = (found.get(id)?.copies ?? 0) + 1;
      found.set(id, { store, copies });
    }
    return [...found].map(([id, entry]) => ({ id, ...entry }));
  };

  const find = async (store: InspectedStore): Promise<Found> => {
    const { name } = store.api.getOptions();
    const storage = storageOf(store);
    // Before it has loaded, its codec may not be ready, for example without a key yet.
    if (!storage || !store.api.hasHydrated()) return {};
    // With `clearCorruptOnFailure`, a load deletes what it can't read. Not this one.
    hub.looking++;
    try {
      const raw = storage.raw as
        | {
            getItem?: (key: string) => unknown;
          }
        | undefined;
      const text =
        typeof raw?.getItem === "function"
          ? ((await raw.getItem(name)) ?? undefined)
          : undefined;
      // Nothing there: don't wake the decoder, which may delete what it can't read.
      if (text === undefined && raw?.getItem) return {};
      const saved = (await storage.getItem(name)) ?? undefined;
      const isText =
        typeof text === "string" && placeOf(raw) !== placeOf(undefined);
      return {
        saved,
        isBroken: !saved && text !== undefined,
        ...(isText && { bytes: new Blob([text]).size }),
      };
    } catch {
      return { isBroken: true };
    } finally {
      hub.looking--;
    }
  };

  /** Why a load would drop what is saved, as `persistSource` decides it. */
  const dropped = (
    store: InspectedStore,
    saved: StorageValue<unknown>,
  ): { short: string; why: string } | undefined => {
    const { buster, maxAge, migrate, version } = store.api.getOptions();
    if (maxAge !== undefined && Date.now() - (saved.timestamp ?? 0) > maxAge) {
      return { short: "Too old", why: "It is older than `maxAge` allows." };
    }
    if (buster !== undefined && saved.buster !== buster) {
      return {
        short: "Another buster",
        why: "It was saved with another `buster`.",
      };
    }
    if (typeof saved.version !== "number" || saved.version === version) return;
    const why = `Saved as version ${saved.version}, and your app is at ${version}.`;
    if (!migrate) {
      return {
        short: "Another version",
        why: `${why} There is no \`migrate\`.`,
      };
    }
    if (store.problem?.what === "migrate") {
      return {
        short: "Couldn’t be migrated",
        why: `${why} \`migrate\` failed: ${reasonOf(store.problem.error)}.`,
      };
    }
    return undefined;
  };

  /**
   * Why nobody can say what a reload brings back: the start isn't known, and it counts.
   * `undefined` if it doesn't.
   */
  const doubtOf = (
    store: InspectedStore,
    saved: StorageValue<unknown> | undefined,
    app: unknown,
    slice: unknown,
  ): string | undefined => {
    if ("initial" in store) return undefined;
    if (store.isOwnMerge?.() !== false)
      return ", and your `merge` may use that";
    if (!isBag(app)) return undefined;
    const has = (bag: unknown, key: string) => isBag(bag) && key in bag;
    const missing = Object.keys(app).find(
      (key) =>
        !has(saved?.state, key) && has(slice, key) && !isAction(app[key]),
    );
    return missing && `, and “${missing}” isn’t saved`;
  };

  /**
   * The state after a reload: what is saved, merged into the state of the start. If nobody
   * knows that one, into the state of now: `doubtOf` tells what that can't answer.
   */
  const afterReload = (
    store: InspectedStore,
    saved: StorageValue<unknown> | undefined,
  ): unknown => {
    const { merge } = store.api.getOptions();
    const start = copyOf(store.initial);
    if (!saved || saved.state === undefined || dropped(store, saved)) {
      return start;
    }
    // Copies: `merge` is a function of the app, and may change what it gets.
    const merged = attempt(() => ({
      state: merge
        ? merge(copyOf(saved.state), start ?? copyOf(store.source.getState()))
        : saved.state,
    }));
    return merged ? merged.state : copyOf(store.initial);
  };

  const judge = (
    store: InspectedStore,
    { saved, isBroken }: Found,
    isSkipped: boolean,
    rows: Row[],
    doubt: string | undefined,
  ): Pick<Look, "state" | "short" | "long"> => {
    const { api, problem } = store;
    const { skipHydration, version } = api.getOptions();
    const status = api.getSaveStatus();
    const reason = problem?.error ? reasonOf(problem.error) : undefined;
    const failed = (short: string, why: string) => ({
      state: "failed" as const,
      short,
      long: `${why} After a reload, ${
        saved && !dropped(store, saved)
          ? "the older values are back."
          : "people start from zero."
      }`,
    });

    if (!store.getStorage()) {
      return failed("Not saved", "There is no storage in this browser.");
    }
    if (!api.hasHydrated()) {
      return {
        state: "waiting",
        short: skipHydration ? "Not loaded yet" : "Loading",
        long: skipHydration
          ? "It has `skipHydration`, so it waits for `rehydrate()`. Nothing is saved before."
          : "The storage hasn’t answered yet.",
      };
    }
    if (store.isOutdated()) {
      return {
        state: "failed",
        short: "An old tab",
        long: "Another tab has saved with a newer version of your app. So this one saves nothing until it is reloaded, and doesn’t overwrite the newer data.",
      };
    }
    if (isBroken) {
      return failed(
        "Can’t be read",
        "The storage has something Persist can’t read.",
      );
    }
    if (status === "saving") {
      return {
        state: "waiting",
        short: "Will be saved in a moment",
        long: "Persist collects quick changes and writes them together.",
      };
    }
    if (!saved && isSkipped) {
      return {
        state: "empty",
        short: "Nothing to save",
        long: "`skipPersist` says there is nothing worth saving.",
      };
    }
    const isDropped = saved && dropped(store, saved);
    if (isDropped) return failed(isDropped.short, isDropped.why);
    const off = rows.filter((row) => row.isOff);
    const isGuess = rows.some((row) => row.isGuess);
    if (status === "failed" && (off.length > 0 || !saved || isGuess || doubt)) {
      return failed(
        "Not saved",
        `Not saved: ${reason ?? "the storage said no"}.`,
      );
    }
    if (problem?.what === "hydrate" && off.length > 0) {
      return failed("Wasn’t loaded", `Wasn’t loaded: ${reason}.`);
    }
    if (
      saved &&
      typeof saved.version === "number" &&
      saved.version !== version
    ) {
      return {
        state: "partly",
        short: "Will be migrated",
        long: `Saved as version ${saved.version}, and your app is at ${version}. The next load brings it over.`,
      };
    }
    if (!saved) {
      return off.length > 0
        ? failed("No saved copy", "Nothing of it is in the storage.")
        : {
            state: "empty",
            short: "Nothing to save yet",
            long: "It has its default values, so there is nothing to bring back.",
          };
    }
    if (doubt) {
      return {
        state: "unsure",
        short: "Can’t say yet",
        long: `The store changed in the moment it was attached. So nobody knows what it starts with${doubt}. Reload once to see.`,
      };
    }
    if (off.length === 0) {
      return {
        state: "safe",
        short: "Survives a reload",
        long:
          "initial" in store
            ? "After a reload, people see exactly this."
            : "What is saved comes back.",
      };
    }
    const other = off.find((row) => row.isOtherKind);
    if (other) {
      const short = `“${other.key}” comes back as ${kindOf(other.back)}`;
      return {
        state: "partly",
        short,
        long: `${short}. The codec of this storage can’t keep ${kindOf(other.app)}.`,
      };
    }
    const short = `${plural(off.length, "value comes", "values come")} back different`;
    return {
      state: "partly",
      short,
      long: off.every((row) => row.isWritten)
        ? `${short}. \`partialize\`, \`merge\` or the codec makes something else of it.`
        : `${short}.`,
    };
  };

  const lookAt = (
    id: string,
    store: InspectedStore,
    copies: number,
    found: Found,
  ): Look => {
    const { name, partialize, skipPersist, version } = store.api.getOptions();
    const { saved, bytes } = found;
    const about = {
      id,
      name,
      store,
      saved,
      bytes,
      copies,
      place: placeOf(storageOf(store)?.raw),
    };
    try {
      const app: unknown = store.source.getState();
      const slice: unknown = partialize ? partialize(app) : app;
      const isSkipped = Boolean(attempt(() => skipPersist?.(slice)));
      // Nobody can say what `migrate` makes of it, or what a storage has that is asleep.
      const isUnknown =
        !store.api.hasHydrated() ||
        (!saved && isSkipped) ||
        (saved !== undefined &&
          typeof saved.version === "number" &&
          saved.version !== version &&
          !dropped(store, saved));
      const doubt = doubtOf(store, saved, app, slice);
      const rows = compare({
        app,
        after: isUnknown ? app : afterReload(store, saved),
        slice,
        saved: saved?.state,
      });
      const verdict = judge(store, found, isSkipped, rows, doubt);
      const { state } = verdict;
      const kept = state === "waiting" || !saved ? slice : saved.state;
      const print = state === "empty" ? "" : textOf(kept);
      return { ...about, ...verdict, rows, print };
    } catch (error) {
      // One store with a state that throws must not hide the others.
      return {
        ...about,
        state: "partly",
        short: "Can’t be shown",
        long: `Reading its state throws: ${reasonOf(error)}.`,
        rows: [],
        print: "",
      };
    }
  };

  const follow = () => {
    const stores = watchers.size > 0 ? living() : [];
    for (const [store, stop] of sources) {
      if (stores.includes(store)) continue;
      stop();
      sources.delete(store);
    }
    for (const store of stores) {
      if (sources.has(store)) continue;
      const subscription = store.source.subscribe(schedule);
      const offStatus = store.api.onSaveStatus(schedule);
      sources.set(store, () => {
        subscription.unsubscribe();
        offStatus();
      });
    }
  };

  const read = async () => {
    const mine = ++round;
    const start = performance.now();
    const stores = newest();
    const found = await Promise.all(stores.map(({ store }) => find(store)));
    if (mine !== round) return;
    looks = stores.map(({ id, store, copies }, index) =>
      lookAt(id, store, copies, found[index]!),
    );
    cost = performance.now() - start;
    for (const watcher of watchers) watcher();
  };

  function schedule() {
    // Also while nobody watches: a new store has to meet the pretended storage.
    if (mode !== "works") for (const store of living()) refuse(store);
    if (watchers.size === 0 || timer !== undefined) return;
    timer = setTimeout(
      () => {
        timer = undefined;
        if (watchers.size === 0) return;
        follow();
        void read();
      },
      Math.max(PAUSE, cost * 5),
    );
  }

  const refuse = (store: InspectedStore) => {
    const storage = store.getStorage();
    // An old tab has stopped already, and another storage would start it again.
    if (!storage || real.has(storage) || store.isOutdated()) return;
    const wasLoaded = store.api.hasHydrated();
    let refusals = 0;
    let lastRefusal = 0;
    const stop = () => {
      if (mode !== "works") throw refusal(mode);
    };
    const pretended: PersistStorage<unknown> = {
      // The core compares it to see that this is no other place, also without a `raw`.
      raw: storage.raw ?? storage,
      ...(storage.peek && { peek: (name) => storage.peek!(name) }),
      getItem(name) {
        if (mode === "blocked") {
          if (!wasLoaded) unloaded.add(store);
          stop();
        }
        // It loads after all, so what it changes from now on is worth saving.
        unloaded.delete(store);
        return storage.getItem(name);
      },
      setItem(name, value) {
        const now = performance.now();
        refusals = now - lastRefusal < AT_ONCE ? refusals + 1 : 1;
        lastRefusal = now;
        // A `retryWrite` that makes its state smaller ends when it fits. So let it fit.
        const fits =
          mode === "full" &&
          refusals > REFUSALS &&
          store.api.getOptions().retryWrite !== undefined;
        if (!fits) stop();
        return storage.setItem(name, value);
      },
      removeItem(name) {
        if (mode === "blocked") stop();
        return storage.removeItem(name);
      },
    };
    real.set(pretended, storage);
    store.api.setOptions({ storage: pretended });
  };

  const release = (store: InspectedStore) => {
    const storage = store.getStorage();
    const behind = storage && real.get(storage);
    if (!behind) return;
    store.api.setOptions({ storage: behind });
    // It never saw what is saved, so to save now would replace that with its defaults.
    if (unloaded.delete(store)) void store.api.rehydrate();
    // Also a `retryWrite` that is still trying: this is the newer write, and ends it.
    else if (store.api.getSaveStatus() !== "saved") store.save();
  };

  const onStorage = (event: StorageEvent) => {
    for (const { store } of newest()) {
      const { name } = store.api.getOptions();
      if (event.key === name && storageOf(store)?.raw === event.storageArea) {
        note(name, "other-tab");
      }
    }
  };

  hub.listeners.add(schedule);

  return {
    looks: () => looks,
    log: () => hub.log,
    mode: () => mode,
    pretend(next) {
      if (next === mode) return;
      mode = next;
      note("The storage", `pretend-${next}`);
      for (const store of living()) {
        if (next === "works") release(store);
        else refuse(store);
      }
    },
    async remove(look) {
      const { name, store } = look;
      removed.set(look, { from: storageOf(store), saves: store.saves });
      try {
        await store.api.clearStorage();
        return true;
      } catch {
        note(name, "not-cleared");
        return false;
      } finally {
        schedule();
      }
    },
    async restore(look) {
      const { name, saved, store } = look;
      const before = removed.get(look);
      const storage = storageOf(store);
      /** Nothing newer was saved, and the store is still there, with this storage. */
      const isStillRight = () =>
        living().includes(store) &&
        storageOf(store) === before?.from &&
        store.saves === before?.saves &&
        store.api.getSaveStatus() !== "saving";
      if (!saved || !storage) return;
      try {
        // Another tab may have saved. Only an async storage leaves time after this.
        const now = storage.getItem(name);
        if (now instanceof Promise ? await now : now) return;
        if (!isStillRight()) return;
        await storage.setItem(name, saved);
        note(name, "restored");
      } catch {
        note(name, "not-restored");
      }
    },
    watch(onChange) {
      watchers.add(onChange);
      if (watchers.size === 1) {
        const interval = setInterval(schedule, EVERY);
        addEventListener("storage", onStorage);
        addEventListener("focus", schedule);
        stopWatching = () => {
          clearInterval(interval);
          removeEventListener("storage", onStorage);
          removeEventListener("focus", schedule);
        };
      }
      schedule();
      return () => {
        if (!watchers.delete(onChange) || watchers.size > 0) return;
        stopWatching();
        follow();
      };
    },
  };
}

/** What `what` means, in words. */
export const say = ({ error, times, what }: InspectEvent): string => {
  const reason = error === undefined ? "" : `: ${reasonOf(error)}`;
  const words: Record<string, string> = {
    loaded: "loaded",
    empty: "loaded, nothing was saved yet",
    expired: "was too old, and was deleted",
    saved: "saved",
    cleared: "deleted from the storage",
    "not-cleared": "couldn’t be deleted, the storage said no",
    restored: "brought back",
    "not-restored": "couldn’t be brought back, the storage said no",
    "other-tab": "changed in another tab",
    outdated: "is older than what another tab has saved, so it saves nothing",
    "pretend-works": "works again",
    "pretend-full": "pretends to be full",
    "pretend-blocked": "pretends to be blocked",
    write: `wasn’t saved${reason}`,
    hydrate: `wasn’t loaded${reason}`,
    migrate: `couldn’t be brought to the new version${reason}`,
    crossTab: `couldn’t follow the other tab${reason}`,
  };
  return `${words[what] ?? what}${times > 1 ? `, ${times} times` : ""}`;
};

export const size = (bytes: number): string =>
  bytes < 1000
    ? plural(bytes, "byte", "bytes")
    : `${(bytes / 1000).toFixed(1)} KB`;

/** What an agent needs to help: the verdict of every store, and what happened. */
export const report = (desk: Desk): string => {
  const stores = desk.looks().flatMap((look) => {
    const { api } = look.store;
    const options = api.getOptions();
    const set = (
      ["throttleMs", "maxAge", "buster", "skipHydration", "crossTab"] as const
    )
      .filter((key) => options[key] !== undefined)
      .map((key) => `${key}: ${options[key]}`);
    const wired = (
      ["partialize", "skipPersist", "migrate", "retryWrite", "onError"] as const
    ).filter((key) => options[key]);
    const off = look.rows.filter((row) => row.isOff);
    return [
      `## ${look.name}: ${look.short}`,
      look.long,
      `- In ${look.place}${look.bytes === undefined ? "" : `, ${size(look.bytes)}`}, version ${look.saved?.version ?? "none"} (the app: ${options.version ?? 0})`,
      ...([...set, ...wired].length > 0
        ? [`- Options: ${[...set, ...wired].join(", ")}`]
        : []),
      ...off
        .slice(0, 20)
        .map(
          ({ app, back, path }) =>
            `- \`${path.join(".") || "value"}\` is ${show(app)}, and after a reload ${back === undefined ? "missing" : show(back)}`,
        ),
      ...(off.length > 20 ? [`- … and ${off.length - 20} more`] : []),
      "",
    ];
  });
  return [
    "# What @stainless-code/persist saves right now",
    `The storage ${{ works: "works", full: "pretends to be full, from the devtools", blocked: "pretends to be blocked, from the devtools" }[desk.mode()]}.`,
    "",
    ...stores,
    "## The last events, newest first",
    ...desk
      .log()
      .slice(-10)
      .toReversed()
      .map(
        (event) =>
          `- ${new Date(event.at).toISOString()} ${event.name}: ${say(event)}`,
      ),
    "",
    "Docs for agents: https://stainless-code.com/persist/llms.txt",
  ].join("\n");
};
