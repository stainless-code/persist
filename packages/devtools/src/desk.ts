import type {
  InspectedStore,
  InspectEvent,
  InspectHub,
  PersistStorage,
  StorageValue,
} from "@stainless-code/persist";

import { compare, kindOf, show } from "./compare";
import type { Row } from "./compare";

/** What the storage does: as always, or as if something was wrong with it. */
export type Mode = "works" | "full" | "blocked";

/** `failed` is lost after a reload, `partly` comes back, but not as it was. */
type State = "safe" | "waiting" | "partly" | "failed" | "empty";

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
  /** Of the text in the storage. `undefined` for a storage that doesn't keep text. */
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
  remove: (look: Look) => Promise<void>;
  /** The way back from {@link Desk.remove}. */
  restore: (look: Look) => Promise<void>;
  /** Calls `onChange` until the returned function is called. Reads nothing before. */
  watch: (onChange: () => void) => () => void;
}

const KEY = Symbol.for("@stainless-code/persist/inspect/1");
/** Many changes in a moment are read once. */
const PAUSE = 40;
/** For what no event tells, such as a change by hand in the tools of the browser. */
const EVERY = 5000;
const PHASES = new Set(["write", "hydrate", "migrate", "crossTab"]);

const getHub = (): InspectHub => {
  const world = globalThis as { [key: symbol]: InspectHub | undefined };
  return (world[KEY] ??= {
    stores: new Set(),
    log: [],
    listeners: new Set(),
  });
};

const reasonOf = (error: unknown): string => {
  const { message, name } = (error ?? {}) as Partial<Error>;
  if (name === "QuotaExceededError") return "the storage is full";
  if (name === "SecurityError") return "the browser blocks the storage";
  return message ?? String(error);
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
  /** From the storage that refuses to the real one behind it. */
  const real = new WeakMap<object, PersistStorage<unknown>>();
  const sources = new Map<InspectedStore, () => void>();

  const note = (name: string, what: string) => {
    hub.log.push({ at: Date.now(), name, what, times: 1 });
    schedule();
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
    const places: unknown[] = [];
    for (const store of hub.stores) {
      const place = storageOf(store)?.raw ?? placeOf(undefined);
      if (!places.includes(place)) places.push(place);
      const id = `${places.indexOf(place)}:${store.api.getOptions().name}`;
      const copies = (found.get(id)?.copies ?? 0) + 1;
      found.set(id, { store, copies });
    }
    return [...found].map(([id, entry]) => ({ id, ...entry }));
  };

  const find = async (store: InspectedStore): Promise<Found> => {
    const { name } = store.api.getOptions();
    const storage = storageOf(store);
    if (!storage) return {};
    try {
      const raw = storage.raw as
        | { getItem?: (key: string) => unknown }
        | undefined;
      const text =
        typeof raw?.getItem === "function"
          ? ((await raw.getItem(name)) ?? undefined)
          : undefined;
      // Nothing there: don't wake the decoder, which may delete what it can't read.
      if (text === undefined && raw?.getItem) return {};
      const saved = (await storage.getItem(name)) ?? undefined;
      return {
        saved,
        isBroken: !saved && text !== undefined,
        ...(typeof text === "string" && { bytes: new Blob([text]).size }),
      };
    } catch {
      return { isBroken: true };
    }
  };

  /** The last thing that went wrong, if nothing went well since. */
  const problemOf = (name: string): InspectEvent | undefined => {
    const last = hub.log.findLast(
      (event) => event.name === name && !event.what.startsWith("other"),
    );
    return last && PHASES.has(last.what) ? last : undefined;
  };

  const judge = (
    store: InspectedStore,
    { saved, isBroken }: Found,
    slice: unknown,
    rows: Row[],
  ): Pick<Look, "state" | "short" | "long"> => {
    const { api } = store;
    const { maxAge, migrate, name, skipHydration, skipPersist, version } =
      api.getOptions();
    const status = api.getSaveStatus();
    const problem = problemOf(name);
    const reason = problem?.error ? reasonOf(problem.error) : undefined;
    const lost = saved
      ? "After a reload, the older values are back."
      : "After a reload, people start from zero.";
    const failed = (short: string, why: string) => ({
      state: "failed" as const,
      short,
      long: `${why} ${lost}`,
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
    const off = rows.filter((row) => row.isOff);
    if (status === "failed" && (off.length > 0 || !saved)) {
      return failed(
        "Not saved",
        `Not saved: ${reason ?? "the storage said no"}.`,
      );
    }
    const isOtherVersion =
      typeof saved?.version === "number" && saved.version !== version;
    const versions = `Saved as version ${saved?.version}, and your app is at ${version}.`;
    if (isOtherVersion && !migrate) {
      return failed("Another version", `${versions} There is no \`migrate\`.`);
    }
    if (
      (problem?.what === "hydrate" || problem?.what === "migrate") &&
      (off.length > 0 || !saved)
    ) {
      return failed("Wasn’t loaded", `Wasn’t loaded: ${reason}.`);
    }
    if (!saved) {
      if (attempt(() => skipPersist?.(slice as never))) {
        return {
          state: "empty",
          short: "Nothing to save",
          long: "`skipPersist` says there is nothing worth saving.",
        };
      }
      const { partialize } = api.getOptions();
      const start = attempt(() =>
        partialize ? partialize(store.initial) : store.initial,
      );
      const hasChanged = compare({
        app: slice,
        slice,
        back: start,
        hasSaved: true,
      }).some((row) => row.isOff);
      return hasChanged
        ? failed("No saved copy", "Nothing of it is in the storage.")
        : {
            state: "empty",
            short: "Nothing to save yet",
            long: "It has its default values, so there is nothing to bring back.",
          };
    }
    if (maxAge !== undefined && Date.now() - (saved.timestamp ?? 0) > maxAge) {
      return failed("Too old", "It is older than `maxAge` allows.");
    }
    if (isOtherVersion) {
      return { state: "partly", short: "Will be migrated", long: versions };
    }
    const [first] = off;
    if (!first) {
      return {
        state: "safe",
        short: "Survives a reload",
        long: "After a reload, people see exactly this.",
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
    return { state: "partly", short, long: `${short}.` };
  };

  const lookAt = (
    id: string,
    store: InspectedStore,
    copies: number,
    found: Found,
  ): Look => {
    const { name, partialize } = store.api.getOptions();
    const app = attempt(() => store.source.getState());
    const slice = attempt(() => (partialize ? partialize(app) : app));
    const { saved, bytes } = found;
    const rows = compare({
      app,
      slice,
      back: saved?.state,
      hasSaved: saved !== undefined || store.api.getSaveStatus() !== "saved",
    });
    const verdict = judge(store, found, slice, rows);
    return {
      id,
      name,
      store,
      ...verdict,
      rows,
      saved,
      bytes,
      copies,
      place: placeOf(storageOf(store)?.raw),
      print:
        verdict.state === "empty"
          ? ""
          : textOf(verdict.state === "waiting" || !saved ? slice : saved.state),
    };
  };

  const follow = () => {
    for (const [store, stop] of sources) {
      if (watchers.size > 0 && hub.stores.has(store)) continue;
      stop();
      sources.delete(store);
    }
    if (watchers.size === 0) return;
    for (const store of hub.stores) {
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
    if (mode !== "works") for (const store of hub.stores) refuse(store);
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
    if (!storage || real.has(storage)) return;
    const stop = () => {
      if (mode !== "works") throw refusal(mode);
    };
    const pretended: PersistStorage<unknown> = {
      raw: storage.raw,
      getItem(name) {
        if (mode === "blocked") stop();
        return storage.getItem(name);
      },
      setItem(name, value) {
        stop();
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
    if (store.api.getSaveStatus() === "failed") store.save();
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
      for (const store of hub.stores) {
        if (next === "works") release(store);
        else refuse(store);
      }
    },
    async remove({ store }) {
      await store.api.clearStorage();
      schedule();
    },
    async restore({ name, saved, store }) {
      if (saved) await storageOf(store)?.setItem(name, saved);
      note(name, "restored");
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
    restored: "brought back",
    "other-tab": "changed in another tab",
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
      `- In ${look.place}, ${look.bytes === undefined ? "size unknown" : size(look.bytes)}, version ${look.saved?.version ?? "none"} (the app: ${options.version ?? 0})`,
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
