import type { SecondReadSource } from "./second-read";

// Library core — ZERO value imports by design (enforced by a test). Adapters
// under `./codecs|backends|transport|sources|frameworks/` each map 1:1 to a
// package entry point; consumers import them directly — no barrel, so every
// dependency edge is the import graph.

/**
 * Minimal string-keyed storage interface (matches `localStorage` /
 * `sessionStorage` at the default `TRaw = string`). Generic over the wire
 * type so structured-clone backends (IndexedDB) can carry objects without a
 * string round-trip — mirrors TanStack Query's
 * `AsyncStorage<TStorageValue = string>`. `TRaw` must not be a thenable: the
 * sync-vs-Promise branch on `getItem` couldn't tell a raw value apart from a
 * pending read. Async detection uses `instanceof Promise` (native, same
 * realm) rather than thenable duck-typing — deliberately, so a stored value
 * whose state happens to carry a `then` property is never mistaken for a
 * pending read; async backends must return native same-realm promises.
 */
export interface StateStorage<TRaw = string> {
  getItem: (name: string) => TRaw | null | Promise<TRaw | null>;
  setItem: (name: string, value: TRaw) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}

/** Wrapper persisted under each key: the state plus its schema version. */
export interface StorageValue<S> {
  state: S;
  version?: number;
  /**
   * Write time, stamped on every write. Basis for `maxAge` expiry on hydrate;
   * a payload without one (e.g. written by a different persist
   * implementation) counts as expired when `maxAge` is configured.
   */
  timestamp?: number;
  /**
   * Cache-buster stamp, written only when the `buster` option is configured.
   * A mismatch discards the payload on hydrate.
   */
  buster?: string;
}

/** What identifies a saved entry without its state. */
export type SavedStamp = Pick<StorageValue<unknown>, "version" | "timestamp">;

/**
 * Keyed store of `StorageValue`s — the encoded storage layer `persistSource`
 * reads and writes. Build one with `createStorage` (backend × codec), use a
 * shipped factory (`createJSONStorage` / `createSerovalStorage`), or
 * hand-roll the three methods for exotic backends.
 */
export interface PersistStorage<S> {
  /**
   * Return `null` for no entry, and for one that can't be used, such as half a text. Tell
   * `onBroken` why in that case. Only a load passes it, so looking at an entry says nothing.
   */
  getItem: (
    name: string,
    onBroken?: (error: unknown) => void,
  ) => StorageValue<S> | null | Promise<StorageValue<S> | null>;
  setItem: (name: string, value: StorageValue<S>) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
  /**
   * Which version is saved, also when this app can't read its state. It must change
   * nothing: no validation, no clean-up. A tab uses it to find out that a newer version
   * of the app has saved, and whether what was saved is still there when something else
   * changes. Return the `timestamp` too, or an app that started with newer data can miss
   * the next save, and a change of something else can write the same again.
   * `createStorage` has it, and a wrapper passes it on. Without it, `getItem` is asked.
   */
  peek?: (name: string) => SavedStamp | null | Promise<SavedStamp | null>;
  /**
   * The raw backing storage object (set by `createStorage`). Cross-tab
   * rehydrate identity-compares `event.storageArea` against it; when absent
   * (hand-rolled implementations), cross-tab falls back to key-only matching.
   * Typed `unknown` deliberately — only identity matters, and typing it
   * `StateStorage<TRaw>` would cascade the wire-type generic into
   * `PersistOptions`/`PersistApi` for no benefit.
   */
  raw?: unknown;
}

/**
 * Pure (de)serialization of a `StorageValue` to/from the backend's wire type
 * (`TRaw`, default `string`) — the codec half of the two-axis split (backend
 * `StateStorage` × codec). A custom codec (superjson / devalue / compression
 * / encryption) plugs into {@link createStorage} here instead of
 * reimplementing the full `PersistStorage` plumbing. For structured-clone
 * backends, {@link identityCodec} skips (de)serialization entirely.
 */
export interface StorageCodec<S, TRaw = string> {
  encode: (value: StorageValue<S>) => TRaw;
  decode: (raw: TRaw) => StorageValue<S>;
  /**
   * The version and time of an entry, for a codec whose `decode` also checks the state:
   * see {@link PersistStorage.peek}. Without it, `decode` is asked.
   */
  peek?: (raw: TRaw) => SavedStamp;
}

/**
 * Programmer / wrong-lane errors from `StorageCodec.decode` that must not be
 * treated as corrupt payload. {@link createStorage} rethrows these instead of
 * returning `null` or running `clearCorruptOnFailure`.
 */
export class PersistDecodeRethrowError extends Error {
  override readonly name = "PersistDecodeRethrowError";
}

/** Standard `JSON.parse` reviver / `JSON.stringify` replacer pass-throughs. */
export interface JsonStorageOptions {
  reviver?: (key: string, value: unknown) => unknown;
  replacer?: (key: string, value: unknown) => unknown;
}

export interface CreateStorageOptions {
  /**
   * Remove the storage key when `codec.decode` throws (corrupt-payload
   * self-heal). {@link PersistDecodeRethrowError} is never treated as corrupt.
   * When off, a corrupt payload hydrates to nothing and stays in storage. Either way,
   * `onError` hears of it.
   * @default false
   */
  clearCorruptOnFailure?: boolean;
}

/**
 * Minimal shape of a browser `storage` event — structural so a non-DOM
 * `crossTabEventTarget` (tests, custom runtimes like a `BroadcastChannel`
 * bridge) can dispatch fakes without the DOM `StorageEvent` global. The real
 * browser `StorageEvent` satisfies this shape.
 */
export interface CrossTabStorageEvent {
  key: string | null;
  newValue: string | null;
  storageArea: unknown;
}

/**
 * Event-target seam for cross-tab sync. Defaults to `window` when
 * `crossTab: true` and one exists; inject a fake to drive simulated
 * `storage` events in non-DOM environments (tests), or a custom bridge
 * (e.g. `BroadcastChannel`) as an alternate transport.
 */
export interface CrossTabEventTarget {
  addEventListener: (
    type: "storage",
    listener: (event: CrossTabStorageEvent) => void,
  ) => void;
  removeEventListener: (
    type: "storage",
    listener: (event: CrossTabStorageEvent) => void,
  ) => void;
}

export interface PersistOptions<TState, TPersistedState = TState> {
  /** Storage key. Must be unique per persisted store. */
  name: string;
  /**
   * Storage layer to read/write. When no backend is available at all (SSR,
   * tests), `persistSource` returns a no-op `PersistApi`. `undefined` is not the same as
   * leaving it out: a storage that was chosen and can't be made, such as
   * `createSessionStorage()` where the browser blocks it, saves nothing, and `onError`
   * hears of it. Up to 0.8.1, it was replaced by `localStorage`. For `Set`/`Map`/
   * `Date` round-trips pass `createSerovalStorage` (from `./codecs/seroval`).
   * @default JSON-encoded `localStorage` (`createJSONStorage`)
   */
  storage?: PersistStorage<TPersistedState>;
  /**
   * Project `TState` to the slice that should be persisted. A change that leaves this
   * slice as it was writes nothing. Its content decides: the same object with something
   * else inside is a change, and a new object with the same inside is none.
   * @default identity — the full state is persisted
   */
  partialize?: (state: TState) => TPersistedState;
  /**
   * Schema version stamped on every write. A stored payload with a different
   * version goes through {@link migrate} on hydrate.
   * @default 0
   */
  version?: number;
  /**
   * Transform persisted state from an older version to the current one.
   * Without it, a version mismatch isn't loaded (reported to `onError`, phase
   * `"migrate"`), and the entry stays until something that is saved changes.
   * For "old values are simply wrong, don't
   * migrate them" see {@link buster}.
   * @param persistedState The stored payload's state, as read from storage.
   * @param version The STORED payload's version (not the configured one).
   */
  migrate?: (
    persistedState: unknown,
    version: number,
  ) => TPersistedState | Promise<TPersistedState>;
  /**
   * Combine persisted state with current state on hydrate.
   * @default shallow spread of persisted over current for objects. A list, a number, a
   * text or a `Map` is taken as it was saved, and so is everything with `persistAtom`. A
   * saved value of another kind than the state isn't loaded, and `onError` hears of it. A
   * saved `null` or `false` over an object says that there was nothing to save.
   */
  merge?: (persistedState: unknown, currentState: TState) => TState;
  /**
   * Skip the initial hydrate read (caller invokes `rehydrate()` manually).
   * @default false
   */
  skipHydration?: boolean;
  /**
   * When true, remove the storage key instead of writing (e.g. the slice equals
   * the default). Evaluated against the **partialized** slice, not the full
   * state — so a non-persisted field changing alone never writes a key whose
   * persisted slice still equals the default. When combined with
   * {@link crossTab}, also wire {@link onCrossTabRemove}.
   * @default undefined (never skip — every eligible write persists)
   */
  skipPersist?: (state: TPersistedState) => boolean;
  /**
   * Storage/migrate error sink. When provided, write/hydrate/migrate errors are
   * routed here instead of `console.*`. The `console.error` / `console.warn`
   * fallback is dev-only (`process.env.NODE_ENV !== "production"`, a
   * bundler-replaceable check so prod tree-shakes it): prod without a sink is
   * silent by design — wire `onError` for production observability. Errors
   * never propagate into the caller's `setState` regardless: one that this callback throws
   * itself shows up as an uncaught error.
   *
   * `hydrate` is also for an entry that is there and can't be used, because it is broken or
   * a schema rejects it. The store then starts with its defaults.
   */
  onError?: (
    error: unknown,
    context: {
      name: string;
      phase: "write" | "hydrate" | "migrate" | "crossTab";
    },
  ) => void;
  /**
   * Optional clear-callback registry. When provided, the store's
   * `clearStorage` is registered there (and unregistered on `destroy()`) so
   * one `registry.clearAll()` — e.g. at logout — wipes every persisted key.
   * When omitted, the store never registers; there is no ambient registry.
   */
  registry?: PersistRegistry;
  /**
   * Opt-in cross-tab sync. When `true`, listens for `storage` events on
   * `crossTabEventTarget` (defaulting to `window`) and calls `rehydrate()`
   * when one matches this store's key + storage area — a change in tab A
   * rehydrates tab B.
   *
   * No echo loops: the browser never fires `storage` in the originating tab,
   * and overlapping rehydrates dedupe via the internal race guard. The
   * listener attaches regardless of `skipHydration`, is removed by
   * `destroy()`, and silently no-ops without a `window`. Key-removal events
   * are owned by {@link onCrossTabRemove} — wire it whenever
   * {@link skipPersist} is also configured.
   * @default false
   */
  crossTab?: boolean;
  /**
   * Override the `storage`-event source for `crossTab`. Inject a fake in
   * tests / non-DOM runtimes, or a custom bridge (e.g. `BroadcastChannel`)
   * when `storage` events aren't the right transport.
   * @default `window`, when one exists
   */
  crossTabEventTarget?: CrossTabEventTarget;
  /**
   * Removal semantics for `crossTab`: invoked when another tab REMOVES this
   * store's key (`storage` event with `newValue: null` — e.g. that tab's
   * `skipPersist` reset-to-default). A removal can't be expressed through
   * `rehydrate()` — "no stored state" keeps the current state, correct for
   * initial hydrate but stale here — so reset to your initial state in this
   * callback. What this part of the store becomes in it is no change: it saves and removes
   * nothing, since the other tab may have saved again. Another part of the same store
   * takes its own fields for a change, so leave them out. Without it, removal events fall back to `rehydrate()` and the
   * local tab keeps its state (tabs diverge on reset-to-default). Pair with
   * {@link skipPersist} whenever {@link crossTab} is on. Throws are contained
   * and reported to `onError` (phase `"crossTab"`).
   */
  onCrossTabRemove?: () => void;
  /**
   * Called once when this tab turns out to be older than what is saved: someone still
   * has it open after you released a new {@link version}, and another tab has saved with
   * that one. From then on, this tab saves nothing, so that it can't overwrite the newer
   * data, and the save status is `failed`. Ask people to reload the page.
   *
   * Saving never waits for that. So with a storage that answers later, a change in the
   * moment before the answer, or a write already on its way, can still win.
   *
   * It is about a tab that was running already. An app that *starts* with newer data, as
   * after a rollback, goes through {@link migrate} and saves as always. Without this
   * callback, {@link onError} is told (phase `"write"`).
   */
  onOutdated?: () => void;
  /**
   * Max age in ms. On hydrate, a payload older than this (by its `timestamp`
   * stamp — a payload without one counts as expired) is treated as absent
   * and the key removed, so the store keeps its current/initial state.
   * Each change of the store starts the time again, also one of something that isn't
   * saved. For those, the time is renewed only once a hundredth of it has passed, and
   * never over what another tab has saved. A load alone doesn't renew it.
   * Expiry runs BEFORE version/migrate — expired data is never migrated.
   * @default undefined (no expiry)
   */
  maxAge?: number;
  /**
   * Cache-buster string, stamped on every write when configured. On hydrate,
   * a stored payload whose `buster` differs is discarded and the key removed
   * — same treatment as {@link maxAge} expiry. Prefer `buster` over
   * `version` + {@link migrate} when semantics changed so completely that old
   * values are wrong and migrating them is pointless.
   * @default undefined (no busting)
   */
  buster?: string;
  /**
   * Trailing throttle window (ms) for subscribe-writes. The first eligible
   * `setState` after a flush schedules a timer; further calls within the
   * window coalesce; when the timer fires, ONE write happens with the state
   * read at flush time (last write wins). Trailing-only — the first call
   * waits out the window instead of writing immediately (TanStack Query's
   * persister throttle is leading+trailing; ours trades first-write latency
   * for a simpler single-timer model). Not throttled: {@link skipPersist}
   * removals (a reset-to-default must drop the key immediately — a pending
   * write is cancelled, the removal supersedes it) and the one-shot
   * post-migrate write-back. `destroy()` flushes a pending write immediately
   * (initiated at teardown; an async backend's `setItem` is fired, not
   * awaited) so no coalesced state is silently dropped. With {@link crossTab},
   * a change that waits is lost when another tab saves: `flush()` when the user
   * leaves the tab, or save the parts under names of their own.
   * @default undefined (no throttling — every change is written at once)
   */
  throttleMs?: number;
  /**
   * Shrink-or-give-up write retry. When a `setItem` throws (sync quota) or
   * rejects (async backend), the callback receives the slice that failed,
   * the error, and `errorCount` (1 on the first invocation, incrementing per
   * retry). Return a smaller state to re-attempt — the storage envelope is
   * rebuilt fresh per attempt (new `timestamp`, current `version`/`buster`)
   * — or `undefined` to give up, which reports the LAST error to `onError`
   * (phase `"write"`) exactly once. This callback IS the termination policy:
   * the loop is uncapped, so a callback that always returns a state spins
   * forever. Applies to both `setItem` paths (subscribe-writes and the
   * post-migrate write-back); `removeItem` paths are excluded and
   * {@link skipPersist} is NOT re-evaluated on retry states. A newer
   * `setState` write or `destroy()` silently abandons an in-flight retry
   * loop — a stale shrunk state never clobbers fresher state. Without the
   * option, the first write error is reported and no retry happens.
   *
   * @example
   * ```ts
   * // Drop the heaviest field progressively; errorCount is the
   * // aggressiveness dial. Terminate with `undefined`.
   * retryWrite: ({ state, errorCount }) => {
   *   if (errorCount === 1) return { ...state, history: state.history.slice(-20) };
   *   if (errorCount === 2) return { ...state, history: [] };
   *   return; // give up — last error goes to onError
   * },
   * ```
   * @default undefined (no retry — first write error is reported)
   */
  retryWrite?: (context: {
    /** The slice that just failed to write. */
    state: TPersistedState;
    error: unknown;
    /** 1 on the first invocation, incrementing per retry. */
    errorCount: number;
  }) => TPersistedState | undefined | Promise<TPersistedState | undefined>;
}

type PersistListener<S> = (state: S) => void;

/**
 * The devtools may also swap the storage, to try what a full one does.
 * @internal
 */
export type InspectedApi = Omit<PersistApi<any, any>, "setOptions"> & {
  setOptions: (options: Partial<PersistOptions<any, any>>) => void;
};

/**
 * A store as `@stainless-code/persist-devtools` sees it.
 * @internal
 */
export interface InspectedStore {
  source: PersistableSource<any>;
  api: InspectedApi;
  /**
   * The state before anything was loaded. Missing when nobody can say, because it changed
   * in the same moment as the store was attached.
   */
  initial?: unknown;
  /** Whether `merge` isn't the one of Persist, so nobody knows what it does. */
  isOwnMerge?: () => boolean;
  /** The storage in use, or `undefined` when the browser has none. */
  getStorage: () => PersistStorage<any> | undefined;
  /** Write the state of now, also when the last write failed. */
  save: () => void;
  /** The last thing that went wrong, if nothing went well since. */
  problem?: InspectEvent;
  /** Whether another tab has saved with a newer version. */
  isOutdated: () => boolean;
  /** How often it was saved, to tell whether that happened since. */
  saves: number;
}

/** @internal */
export interface InspectEvent {
  at: number;
  /** The name of the store. */
  name: string;
  what: string;
  error?: unknown;
  /** The same thing in a row is one event. */
  times: number;
}

/**
 * Where the stores of a page meet the devtools. It lives on `globalThis` and outlasts
 * both sides, so it doesn't matter who loads first, or how often Persist is bundled.
 * @internal
 */
export interface InspectHub {
  /** Weak: a store the app has let go of isn't kept because of the devtools. */
  stores: Set<WeakRef<InspectedStore>>;
  /** The latest ones, newest last. */
  log: InspectEvent[];
  listeners: Set<() => void>;
  /** How many reads of the devtools are on their way. They must not delete anything. */
  looking: number;
}

/**
 * Whether the latest change is in the storage. `saving` covers a change that waits for
 * {@link PersistOptions.throttleMs} or for loading, too.
 */
export type SaveStatus = "saved" | "saving" | "failed";

/** Lifecycle handle returned by `persistSource` / `persistStore` / `persistAtom`. */
export interface PersistApi<TState, TPersistedState = TState> {
  /**
   * Replace options while the app runs. An `undefined` is ignored. `name`, `storage`,
   * `registry`, `crossTab` and `crossTabEventTarget` are fixed from the start, and
   * another one throws: with another name, the state of now would be saved there. For
   * another user, load the page anew: https://stainless-code.com/persist/guides/several-users
   */
  setOptions: (
    options: Partial<
      Omit<
        PersistOptions<TState, TPersistedState>,
        "name" | "storage" | "registry" | "crossTab" | "crossTabEventTarget"
      >
    >,
  ) => void;
  /**
   * Write a waiting change now, and wait until the storage has it. The write starts
   * before `flush` returns, so it also works while a page goes away. Resolves to
   * whether the latest change is in the storage. Never rejects: errors go to
   * {@link PersistOptions.onError}. While the store loads, it waits for that first.
   */
  flush: () => Promise<boolean>;
  /** Whether the latest change is in the storage. Always `failed` without a storage. */
  getSaveStatus: () => SaveStatus;
  /**
   * Listen for changes of the save status. A write that is done at once, as with
   * `localStorage`, doesn't pass through `saving`. Returns an unsubscribe fn.
   */
  onSaveStatus: (fn: (status: SaveStatus) => void) => () => void;
  /**
   * Remove this store's key from storage. The state stays in memory, and the next change
   * saves it again. A load that is on its way brings in nothing any more.
   */
  clearStorage: () => void | Promise<void>;
  /**
   * Re-run hydration from storage. Awaitable — resolves after the merge
   * landed and finish-hydration listeners ran. Overlapping calls race-guard:
   * the latest call wins, stale ones resolve without effect.
   *
   * What is saved wins over a change made while it loads. From the second load on, it
   * reads twice, to look for a newer version first. So with a storage that answers
   * later, that moment is longer.
   */
  rehydrate: () => Promise<void> | void;
  /**
   * Whether the first load has ended, also when it failed. From then on, it stays `true`:
   * the app is in use, and a later load, such as one for another tab, must not take its page
   * away. {@link onHydrate} and {@link onFinishHydration} tell of each of those.
   */
  hasHydrated: () => boolean;
  /** Listen for hydration START (per (re)hydrate). Returns an unsubscribe fn. */
  onHydrate: (fn: (state: TState) => void) => () => void;
  /**
   * Listen for hydration END — success or failure, and also when there is no storage.
   * Returns an unsubscribe fn. A listener that is added in the same moment as the store is
   * attached never misses the first one. One that comes later has to ask
   * {@link hasHydrated}, too. On a server without a storage, nobody is called.
   *
   * After a load that couldn't read, a change reads again, and nobody is called for that.
   * Listen to the store itself to hear what it brings.
   */
  onFinishHydration: (fn: (state: TState) => void) => () => void;
  getOptions: () => PersistOptions<TState, TPersistedState>;
  /**
   * Full teardown: detach the source subscription, remove the cross-tab
   * listener, unregister from the clear registry, FLUSH any pending
   * throttled write (one immediate attempt, initiated at teardown — an async
   * backend's `setItem` is fired, not awaited; see
   * {@link PersistOptions.throttleMs}), and cancel any in-flight hydrate and
   * {@link PersistOptions.retryWrite} loop. A change made during that hydrate goes with
   * it, so `await flush()` first if it matters. Required for non-singleton
   * persisted stores (created per mount/scope) to avoid leaks; module
   * singletons never need it.
   */
  destroy: () => void;
}

/**
 * Minimal reactive source `persistSource` can attach to. `Store` and writable
 * `Atom` from `@tanstack/store` satisfy this via the `persistStore` /
 * `persistAtom` adapters; pass a custom implementation to persist anything else.
 */
export interface PersistableSource<TState> {
  getState: () => TState;
  setState: (updater: (prev: TState) => TState) => void;
  subscribe: (listener: () => void) => {
    unsubscribe: () => void;
    /**
     * For a store that calls its listeners a moment later, such as Valtio: call `listener`
     * now, if something has changed that it hasn't been told yet. Asked before a load, a
     * clear, a reset by another tab, and `destroy()`.
     */
    tellNow?: () => void;
  };
  /**
   * Turn what is about to be written, the result of `partialize`, into plain data.
   * You need it if your store wraps its values in proxies, because IndexedDB
   * can't save those.
   */
  toPlain?: <T>(slice: T) => T;
  /**
   * The store that this reads. When you save two parts of one store, both need the same
   * one here, so that the load of one part isn't taken for a change of the other.
   * @default this source itself
   */
  store?: object;
}

/**
 * Clear-callback registry for persisted stores. The core has no ambient
 * module state and never auto-registers: a store joins a registry only via
 * its `registry` option. The application owns the instance and decides when
 * `clearAll()` runs (typically session end / logout).
 */
export interface PersistRegistry {
  /** Register a clear callback; returns an unregister fn. */
  register: (clearStorage: () => void | Promise<void>) => () => void;
  /**
   * Wipe every registered store's key. Each registered clear is attempted
   * even if one throws — the first rejection is re-thrown after all run.
   */
  clearAll: () => Promise<void>;
}

/**
 * Build a `PersistRegistry`. `clearAll` uses `allSettled` +
 * rethrow-first-rejection semantics: one throwing backend can't skip the
 * remaining clears, and the caller still sees the first failure.
 */
export function createPersistRegistry(): PersistRegistry {
  const clears = new Set<() => void | Promise<void>>();
  return {
    register(clearStorage) {
      clears.add(clearStorage);
      return () => clears.delete(clearStorage);
    },
    async clearAll() {
      const results = await Promise.allSettled(
        [...clears].map((clear) => Promise.resolve().then(clear)),
      );
      const rejected = results.find(
        (r): r is PromiseRejectedResult => r.status === "rejected",
      );
      if (rejected) throw rejected.reason;
    },
  };
}

/**
 * Options for {@link createMigrationChain}.
 */
export interface CreateMigrationChainOptions<S> {
  /** Current schema version — must equal {@link PersistOptions.version}. */
  version: number;
  /**
   * Per-version migration steps, keyed by the version each step transforms
   * *from*: `steps[N]` takes vN state → v(N+1). The covered range
   * `[minKey, version-1]` must be gap-free (validated eagerly at
   * construction); `minKey > 0` drops support for older versions. Each
   * step may be sync or Promise.
   */
  steps: Record<number, (state: S) => S | Promise<S>>;
  /**
   * Stored payload's version is *newer* than {@link version} (a downgrade).
   * `"throw"` (default) → the returned `migrate` throws → persist-core
   * routes it to `onError` phase `"migrate"`. `"discard"` → `migrate`
   * resolves `undefined` → hydrate keeps the current/initial state and
   * writes it back, replacing the stored payload.
   */
  onNewer?: "discard" | "throw";
  /**
   * Stored payload's version is older than the chain's earliest step
   * (`minKey > 0` — you dropped support for that version). `"discard"`
   * (default) → hydrate keeps the current/initial state and writes it
   * back, replacing the stored payload. `"throw"` → `onError` phase
   * `"migrate"`.
   */
  onOlder?: "discard" | "throw";
}

/**
 * Build a `migrate` callback from a per-version step chain. The returned
 * function walks `steps[fromVersion]` → `steps[fromVersion+1]` → … →
 * `steps[version-1]`, awaiting each, so a payload at any supported older
 * version migrates to the current one. Plug it straight into
 * {@link PersistOptions.migrate}.
 *
 * Beyond TanStack Persist's `buster` (which discards on mismatch) — this
 * transforms instead. The chain is validated eagerly at construction: a
 * gap in the covered range, an out-of-range key, or a non-integer version
 * throws now, not on a payload months later.
 *
 * @example
 * ```ts
 * import { createMigrationChain } from "@stainless-code/persist";
 * import { persistStore } from "@stainless-code/persist/sources/tanstack-store";
 *
 * const migrate = createMigrationChain<Prefs>({
 *   version: 3,
 *   steps: {
 *     0: (s) => ({ ...s, theme: "light" }),
 *     1: (s) => ({ ...s, filters: [] }),
 *     2: (s) => ({ ...s, layout: "grid" }),
 *   },
 * });
 * persistStore(store, { name: "app:prefs:v3", version: 3, migrate });
 * ```
 */
export function createMigrationChain<S>(
  options: CreateMigrationChainOptions<S>,
): (state: unknown, fromVersion: number) => Promise<S> {
  const { version, steps, onNewer = "throw", onOlder = "discard" } = options;

  if (!Number.isInteger(version) || version < 0) {
    throw new Error(
      `[createMigrationChain] version must be a non-negative integer, got ${version}`,
    );
  }

  const fromKeys: number[] = [];
  for (const key of Object.keys(steps)) {
    const from = Number(key);
    if (!Number.isInteger(from) || from < 0 || from >= version) {
      throw new Error(
        `[createMigrationChain] step key must be a non-negative integer in [0, ${version - 1}], got "${key}"`,
      );
    }
    fromKeys.push(from);
  }
  fromKeys.sort((a, b) => a - b);
  // The covered range is [minKey, version-1]; no gaps within it.
  const minKey = fromKeys.length ? fromKeys[0] : 0;
  for (let from = minKey; from < version; from++) {
    if (typeof steps[from] !== "function") {
      throw new Error(
        `[createMigrationChain] missing migration step from v${from} (gap in [${minKey}, ${version - 1}])`,
      );
    }
  }

  return async (state, fromVersion) => {
    if (!Number.isInteger(fromVersion)) {
      throw new Error(
        `[createMigrationChain] stored version must be an integer, got ${fromVersion}`,
      );
    }
    if (fromVersion > version) {
      if (onNewer === "throw") {
        throw new Error(
          `[createMigrationChain] stored version ${fromVersion} is newer than current ${version} (downgrade not supported)`,
        );
      }
      return undefined as unknown as S;
    }
    if (fromVersion < minKey) {
      if (onOlder === "throw") {
        throw new Error(
          `[createMigrationChain] stored version ${fromVersion} is older than the chain's earliest supported v${minKey}`,
        );
      }
      return undefined as unknown as S;
    }
    let current = state as S;
    for (let from = fromVersion; from < version; from++) {
      current = await steps[from](current);
    }
    return current;
  };
}

/**
 * JSON codec — no `Set` / `Map` / `Date` round-trip. Accepts the standard
 * `JSON.parse` reviver / `JSON.stringify` replacer.
 */
export const jsonCodec = <S>(
  options?: JsonStorageOptions,
): StorageCodec<S> => ({
  encode: (value) => JSON.stringify(value, options?.replacer),
  decode: (raw) => JSON.parse(raw, options?.reviver) as StorageValue<S>,
});

/**
 * Identity codec for structured-clone backends (`TRaw = StorageValue<S>`):
 * the backend stores the envelope natively — IndexedDB's structured-clone
 * algorithm round-trips `Set` / `Map` / `Date` without any serialization, so
 * string codecs (JSON / seroval) become pure overhead there. Never use with
 * string-only backends (`localStorage`).
 */
export const identityCodec = <S>(): StorageCodec<S, StorageValue<S>> => ({
  encode: (value) => value,
  decode: (raw) => raw,
});

/** The text that an entry has in its storage. Only for codecs that make one. */
const textOf = /* @__PURE__ */ new WeakMap<object, string>();

/** How a storage from `createStorage` encodes an entry. */
const encodeOf = /* @__PURE__ */ new WeakMap<
  object,
  (entry: StorageValue<any>) => unknown
>();

/**
 * For a wrapper that hands on `other` instead of an entry that it has read, or instead of
 * the storage itself.
 * @internal
 */
export function passText<T extends object>(from: object, other: T): T {
  const text = textOf.get(from);
  if (text !== undefined) textOf.set(other, text);
  const encode = encodeOf.get(from);
  if (encode) encodeOf.set(other, encode);
  return other;
}

/**
 * The one shared `PersistStorage` plumbing: getStorage try-guard (returns
 * `undefined` when the backend is unavailable), sync-vs-Promise branching on
 * `getItem`, and unified corrupt-payload handling (decode throw → `null` +
 * optional key removal via `clearCorruptOnFailure`). Pass any
 * {@link StorageCodec} to swap the serialization format without
 * reimplementing this layer.
 *
 * @example
 * ```ts
 * // custom codec (superjson, devalue, compression, encryption, …)
 * const storage = createStorage<Prefs>(
 *   () => localStorage,
 *   { encode: superjson.stringify, decode: superjson.parse },
 *   { clearCorruptOnFailure: true },
 * );
 * ```
 */
export function createStorage<S, TRaw = string>(
  getStorage: () => StateStorage<TRaw>,
  codec: StorageCodec<S, TRaw>,
  options?: CreateStorageOptions,
): PersistStorage<S> | undefined {
  let storage: StateStorage<TRaw>;
  try {
    storage = getStorage();
  } catch {
    return;
  }

  // Node 22+ exposes a `localStorage` global whose methods are `undefined`
  // without a valid `--localstorage-file` path. The lookup doesn't throw — the
  // global exists as an object — so without this shape check the broken
  // backend passes availability and crashes in `hydrate` at `storage.getItem`.
  if (
    typeof storage?.getItem !== "function" ||
    typeof storage?.setItem !== "function" ||
    typeof storage?.removeItem !== "function"
  ) {
    return;
  }

  /** The latest text, so that a look which finds it again needs no `decode`. */
  let latest: { raw: string; stamp: SavedStamp } | undefined;
  const noteText = (value: StorageValue<S>, raw: TRaw) => {
    if (
      typeof raw === "string" &&
      typeof value === "object" &&
      value !== null
    ) {
      textOf.set(value, raw);
      latest = { raw, stamp: value };
    }
    return value;
  };

  const parseStored = (
    name: string,
    raw: TRaw | null,
    onBroken?: (error: unknown) => void,
  ): StorageValue<S> | null => {
    if (raw === null) return null;
    try {
      return noteText(codec.decode(raw), raw);
    } catch (error) {
      // Wrong-lane / programmer decode errors must surface — not clearCorrupt.
      if (error instanceof PersistDecodeRethrowError) throw error;
      onBroken?.(error);
      if (options?.clearCorruptOnFailure && !areDevtoolsLooking()) {
        // Best-effort cleanup; an async backend's rejected removeItem must not
        // become an unhandled rejection outside every containment path.
        try {
          const removal = storage.removeItem(name);
          if (removal instanceof Promise) removal.catch(() => {});
        } catch {
          // sync removeItem throw — corrupt payload already neutralized by
          // returning null; nothing more to clean up
        }
      }
      return null;
    }
  };

  const made: PersistStorage<S> = {
    getItem(name, onBroken) {
      const raw = storage.getItem(name) ?? null;
      if (raw instanceof Promise) {
        return raw.then((value) => parseStored(name, value ?? null, onBroken));
      }
      return parseStored(name, raw, onBroken);
    },
    setItem(name, value) {
      const raw = codec.encode(value);
      noteText(value, raw);
      return storage.setItem(name, raw) as void | Promise<void>;
    },
    removeItem(name) {
      return storage.removeItem(name) as void | Promise<void>;
    },
    peek(name) {
      const stampOf = (raw: TRaw | null | undefined): SavedStamp | null => {
        try {
          if (raw == null) return null;
          if (raw === latest?.raw) return latest.stamp;
          return codec.peek ? codec.peek(raw) : codec.decode(raw);
        } catch {
          return null;
        }
      };
      const raw = storage.getItem(name);
      return raw instanceof Promise ? raw.then(stampOf) : stampOf(raw);
    },
    // Expose the raw backend so cross-tab rehydrate can compare
    // `event.storageArea` against the actual `Storage` object (TanStack DB
    // reference guard). Custom `PersistStorage` impls without this field fall
    // back to key-only matching.
    raw: storage,
  };
  encodeOf.set(made, (entry) => codec.encode(entry));
  return made;
}

/**
 * Build a JSON-encoded `PersistStorage` (no `Set`/`Map`/`Date` round-trip).
 * The backend is the argument — `() => localStorage`, `() => sessionStorage`,
 * or any custom `StateStorage`. For corrupt-payload self-heal
 * (`clearCorruptOnFailure`), use
 * `createStorage(getStorage, jsonCodec(options), { clearCorruptOnFailure })`
 * directly — this factory's options are codec-only (reviver/replacer).
 */
export function createJSONStorage<S>(
  getStorage: () => StateStorage,
  options?: JsonStorageOptions,
): PersistStorage<S> | undefined {
  return createStorage(getStorage, jsonCodec<S>(options));
}

/**
 * Build a JSON-encoded `PersistStorage` over `sessionStorage` — per-tab, so
 * `crossTab` is meaningless.
 */
export function createSessionStorage<S>(
  options?: JsonStorageOptions,
): PersistStorage<S> | undefined {
  return createJSONStorage<S>(() => sessionStorage, options);
}

/** A list, a `Map`, a `Set` or a `Date`, which have no fields to go through. Otherwise its type. */
const kindOf = (value: unknown) =>
  Array.isArray(value)
    ? Array
    : ([Map, Set, Date].find((kind) => value instanceof kind) ?? typeof value);

/** What 0.8.0 has made of a text, a number or a boolean: `{ 0: "h", 1: "i" }`, or `{}`. */
const isDamaged = (saved: unknown) =>
  !!saved &&
  kindOf(saved) === "object" &&
  Object.keys(saved).every((key, i) => key === `${i}`);

/**
 * Default merge: shallow-spread persisted over current. Single definition
 * referenced by both the options initializer and the hydrate fallback.
 *
 * Only two objects have fields to spread. Any other state is taken as it was saved. A saved
 * value of another kind can't replace an object or a list: the app would find a store that
 * is none. It isn't loaded then, as with a broken entry.
 */
const shallowSpreadMerge = <TState>(
  persistedState: unknown,
  currentState: TState,
): TState => {
  const saved = persistedState as TState;
  if (currentState == null) return saved;
  const kind = kindOf(currentState);
  const isValue = typeof currentState !== "object";
  // Such as from `partialize: (state) => state.draft && { … }`: there was nothing to save.
  if (!isValue && !saved) return currentState;
  if (isValue ? isDamaged(saved) : kindOf(saved) !== kind)
    throw new Error(
      "[persistStore] What is saved is another kind of value than the state. Add `merge`.",
    );
  return kind === "object" ? { ...currentState, ...saved } : saved;
};

/**
 * Spread `patch` into `base` skipping explicit `undefined` values, so a caller
 * passing `{ merge: undefined }` to `setOptions` can't clobber an existing
 * (or default) value — only real values win.
 */
function mergeDefined<T extends object>(base: T, patch: Partial<T>): T {
  const result = { ...base } as T;
  for (const key of Object.keys(patch) as Array<keyof T & string>) {
    if (patch[key] !== undefined) {
      result[key] = patch[key] as T[keyof T & string];
    }
  }
  return result;
}

const INSPECT_LOG_LENGTH = 200;
/** The number is the version of {@link InspectHub}, which two packages share. */
const INSPECT_KEY = () => Symbol.for("@stainless-code/persist/inspect/1");
const inspectWorld = () =>
  globalThis as { [key: symbol]: InspectHub | undefined };

/** Whether the devtools are reading, and not the app. See {@link inspect}. */
function areDevtoolsLooking(): boolean {
  try {
    if (process.env.NODE_ENV === "development") {
      return Boolean(inspectWorld()[INSPECT_KEY()]?.looking);
    }
  } catch {
    // A page without a bundler has no `process`. It has no devtools either.
  }
  return false;
}

type Hear = (event: Event) => void;

/** On its own, so that nothing in its scope keeps `hear`. */
function weakListener(
  target: Pick<EventTarget, "removeEventListener">,
  type: string,
  ref: { deref: () => Hear | undefined },
): Hear {
  return function listener(event) {
    const hear = ref.deref();
    if (hear) hear(event);
    else target.removeEventListener?.(type, listener);
  };
}

/**
 * Listen without keeping the store: one that nobody destroys can still go away. So the
 * store has to keep what is returned, with `hear` in it.
 */
function listenWeakly(
  target: Pick<EventTarget, "addEventListener" | "removeEventListener">,
  type: string,
  hear: Hear,
): { hear: Hear; stop: () => void } | undefined {
  if (typeof target?.addEventListener !== "function") return undefined;
  const listener =
    typeof WeakRef === "undefined"
      ? hear
      : weakListener(target, type, new WeakRef(hear));
  target.addEventListener(type, listener);
  return { hear, stop: () => target.removeEventListener?.(type, listener) };
}

interface Inspection {
  tell: (what: string, error?: unknown) => void;
  /** Something was told before the start was sure. */
  forgetStart: () => void;
  leave: () => void;
}

/** Some stores change their state in place, and the start would change along with it. */
function copyPlain<T>(value: T, seen = new Map<unknown, unknown>()): T {
  if (typeof value !== "object" || value === null) return value;
  if (seen.has(value)) return seen.get(value) as T;
  const keep = <C>(copy: C): C => {
    seen.set(value, copy);
    return copy;
  };
  if (value instanceof Date) return keep(new Date(value)) as T;
  if (value instanceof Map) {
    const copy = keep(new Map());
    for (const [key, inner] of value) {
      copy.set(copyPlain(key, seen), copyPlain(inner, seen));
    }
    return copy as T;
  }
  if (value instanceof Set) {
    const copy = keep(new Set());
    for (const inner of value) copy.add(copyPlain(inner, seen));
    return copy as T;
  }
  const prototype: unknown = Object.getPrototypeOf(value);
  const isList = Array.isArray(value);
  if (!isList && prototype !== Object.prototype && prototype !== null) {
    return value;
  }
  const copy = keep(
    (isList ? new Array(value.length) : {}) as Record<string, unknown>,
  );
  for (const [key, inner] of Object.entries(value)) {
    copy[key] = copyPlain(inner, seen);
  }
  return copy as T;
}

/**
 * Everything that is in a value, one after the other, in one flat list that nobody else can
 * change. Gives back `old` itself when that has the same in it. Then a storage that keeps
 * objects, such as IndexedDB, saves the same, with the order of keys and with one object in
 * two places. Throws for an object of a class, since that may have hidden parts.
 * How many parts come next is always in it, so one list is never the start of another.
 */
function listAll(value: unknown, old: unknown[] = []): unknown[] {
  let list = old;
  let next = 0;
  const places = new Map<object, number>();
  const add = (part: unknown) => {
    if (list === old) {
      if (Object.is(part, old[next])) return void next++;
      list = old.slice(0, next);
    }
    list[next++] = part;
  };
  const visit = (part: unknown): void => {
    if (typeof part !== "object" || part === null) return add(part);
    const place = places.get(part);
    if (place !== undefined) {
      add(listAll); // Nothing else in a list is this.
      return add(place);
    }
    places.set(part, places.size);
    const kind: unknown = Object.getPrototypeOf(part) ?? Object.prototype;
    add(kind);
    if (kind === Date.prototype) return add(+part);
    if (kind === Map.prototype || kind === Set.prototype)
      return visit([...(part as Set<unknown>)]);
    const isList = kind === Array.prototype;
    const keys = isList || kind === Object.prototype ? Object.keys(part) : [];
    const parts = part as Record<string, unknown> & unknown[];
    const { length } = keys;
    // A list with gaps or with names is rare, and has other keys than its numbers.
    const isPlain = isList
      ? parts.length === length &&
        (!length || keys[length - 1] === `${length - 1}`)
      : kind === Object.prototype;
    if (!isPlain || "toJSON" in part) {
      // The content of a file never changes, so the same object is enough.
      if (typeof Blob !== "undefined" && part instanceof Blob) return add(part);
      throw new Error("[persistStore] Can't look into this object.");
    }
    add(length);
    for (let i = 0; i < length; i++) {
      if (!isList) add(keys[i]);
      visit(parts[isList ? i : keys[i]!]);
    }
  };
  visit(value);
  return list;
}

function joinInspectHub(store: InspectedStore): Inspection {
  // Later, and in two steps, for the same reasons as `knowStart`.
  let isSure = true;
  let start: unknown;
  void Promise.resolve()
    .then(() => void (start = copyPlain(store.source.getState())))
    .then(() => {
      if (isSure) store.initial = start;
    })
    .catch(() => {});

  const hub = (inspectWorld()[INSPECT_KEY()] ??= {
    stores: new Set(),
    log: [],
    listeners: new Set(),
    looking: 0,
  });
  const changed = () => {
    for (const listener of hub.listeners) listener();
  };
  const entry = new WeakRef(store);
  hub.stores.add(entry);
  changed();
  return {
    tell(what, error) {
      const { name } = store.api.getOptions();
      const last = hub.log.at(-1);
      if (last && last.name === name && last.what === what && !error) {
        last.times++;
        last.at = Date.now();
      } else {
        hub.log.push({ at: Date.now(), name, what, error, times: 1 });
        if (hub.log.length > INSPECT_LOG_LENGTH) hub.log.shift();
      }
      store.problem = error ? hub.log.at(-1) : undefined;
      if (what === "saved") store.saves++;
      changed();
    },
    forgetStart() {
      isSure = false;
    },
    leave() {
      hub.stores.delete(entry);
      changed();
    },
  };
}

/**
 * Show a store to the devtools. Only in development and only in a browser: a server
 * would collect the stores of every request. A bundler drops all of it for production.
 */
function inspect(
  source: PersistableSource<any>,
  api: InspectedApi,
  rest?: Pick<
    InspectedStore,
    "getStorage" | "isOutdated" | "isOwnMerge" | "save"
  >,
): Inspection | undefined {
  try {
    if (process.env.NODE_ENV === "development") {
      // TypeScript says it by itself. Plain JavaScript would wait for a call forever.
      const options = api.getOptions();
      if ("onRehydrateStorage" in options) {
        console.warn(
          `[persistStore] '${options.name}' has \`onRehydrateStorage\`, which is gone since 0.8.0. Use \`onFinishHydration\` and \`onError\`: https://stainless-code.com/persist/start/move`,
        );
      }
      if (typeof document === "undefined") return undefined;
      return joinInspectHub({
        source,
        api,
        getStorage: () => undefined,
        isOutdated: () => false,
        save() {},
        saves: 0,
        ...rest,
      });
    }
  } catch {
    // A page without a bundler has no `process`. It has no devtools either.
  }
  return undefined;
}

/** Nothing is ever loaded or saved. The rest says how loading goes. */
function createNoopApi<TState, TPersistedState>(
  options: PersistOptions<TState, TPersistedState>,
  hydration: Pick<
    PersistApi<TState, TPersistedState>,
    "rehydrate" | "hasHydrated" | "onHydrate" | "onFinishHydration" | "destroy"
  >,
): PersistApi<TState, TPersistedState> {
  return {
    ...hydration,
    setOptions() {},
    flush: () => Promise.resolve(false),
    getSaveStatus: () => "failed",
    onSaveStatus: () => () => {},
    clearStorage() {},
    getOptions: () => options,
  };
}

function resolveDefaultStorage<TState, TPersistedState>(
  options: PersistOptions<TState, TPersistedState>,
): PersistStorage<TPersistedState> | undefined {
  // One that was chosen and can't be made is `undefined`. It is never swapped for another.
  if ("storage" in options) return options.storage;
  // No `typeof` guard: it throws too where the browser blocks site data.
  // `createStorage` reads the global in its own try and returns `undefined`.
  // JSON default keeps the core zero-dep — a seroval default would drag a
  // runtime dependency into every consumer. `Set`/`Map`/`Date` users opt in
  // by passing `createSerovalStorage` from `./codecs/seroval` explicitly.
  return createJSONStorage<TPersistedState>(() => localStorage);
}

type Form = string | unknown[] | null;

/** What the storage has, as far as this tab knows. See docs/architecture.md. */
interface Known {
  /**
   * The text of the entry, or a list of everything in it when the codec makes no text.
   * `null` for no entry, because of `skipPersist`.
   */
  form: Form;
  /** The time of the entry. The start of a store is older than any. */
  at: number;
  /** `merge`, a codec or a schema has changed what was loaded, and that isn't saved yet. */
  isOwed?: boolean;
  /** The write may still fail. Until it has arrived, a change of anything writes again. */
  isOnItsWay?: boolean;
}

/** Older than any entry. */
const NOTHING: Known = { at: 0, form: null };

/** With `maxAge`, a change of something else renews the time after this share of it. */
const RENEW_AFTER = 1 / 100;

/** The stores that are telling of a load right now. */
const loading = /* @__PURE__ */ new WeakSet<object>();

/** The store that a load is changing at this very moment. */
let merging: object | undefined;

/** They belong to one instance from its start to its end. `setOptions` leaves them out. */
const FIXED_OPTIONS = [
  "name",
  "storage",
  "registry",
  "crossTab",
  "crossTabEventTarget",
] as const;

/** What a write ends in. `unchanged`: there was nothing to write. */
type WriteResult = boolean | "unchanged";

/**
 * Attach persist to any `PersistableSource`: hydrate from storage on create,
 * write when a `setState` has changed what is saved. Returns the lifecycle `PersistApi`.
 * No-op `PersistApi` when storage is unavailable (SSR / tests / a browser that blocks it).
 */
export function persistSource<TState, TPersistedState = TState>(
  source: PersistableSource<TState>,
  baseOptions: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  // `mergeDefined` (not a plain spread) so an explicit `merge: undefined` in
  // caller options can't clobber a default at create time — same guard
  // `setOptions` applies (matters most for `persistAtom`, whose replace-merge
  // default protects primitive states from being spread into `{}`).
  let options: PersistOptions<TState, TPersistedState> = mergeDefined(
    {
      version: 0,
      merge: shallowSpreadMerge,
    } as PersistOptions<TState, TPersistedState>,
    baseOptions,
  );

  let storage = resolveDefaultStorage(baseOptions);
  let inspection: Inspection | undefined;

  // Error sink — full contract on the `onError` option JSDoc (dev-only
  // console fallback, silent prod by design). Errors never reach the
  // caller's `setState` either way.
  const reportError = (
    error: unknown,
    phase: "write" | "hydrate" | "migrate" | "crossTab",
  ) => {
    inspection?.tell(phase, error);
    if (options.onError) {
      try {
        options.onError(error, { name: options.name, phase });
      } catch (thrown) {
        // The app's own error, so it is uncaught like one in an event listener.
        setTimeout(() => {
          throw thrown;
        });
      }
    } else if (process.env.NODE_ENV !== "production") {
      console.error(
        `[persistStore] ${phase} error for '${options.name}':`,
        error,
      );
    }
  };

  const hydrationListeners = new Set<PersistListener<TState>>();
  const finishHydrationListeners = new Set<PersistListener<TState>>();
  /** One that throws keeps nobody else from hearing it. */
  const tellAll = (listeners: Set<PersistListener<TState>>) => {
    for (const listener of listeners) {
      try {
        listener(source.getState());
      } catch (error) {
        reportError(error, "hydrate");
      }
    }
  };

  const listenTo =
    (listeners: Set<PersistListener<TState>>) =>
    (fn: PersistListener<TState>) => {
      listeners.add(fn);
      return () => void listeners.delete(fn);
    };
  const onHydrate = listenTo(hydrationListeners);
  const onFinishHydration = listenTo(finishHydrationListeners);

  // In plain JavaScript, it can be anything, such as a promise.
  if (typeof storage?.getItem !== "function") {
    const isServer = typeof window === "undefined";
    let message = `[persistStore] Unable to persist '${options.name}' — storage unavailable.`;
    if ("storage" in baseOptions && !isServer)
      message += storage
        ? " `storage` has no `getItem`. If it is a promise, await it first."
        : ` \`storage\` is \`${storage}\`. For localStorage, leave it out.`;
    if (options.onError) {
      reportError(new Error(message), "hydrate");
    } else if (process.env.NODE_ENV !== "production") {
      console.warn(message);
    }
    // A server never has a storage, so there is nothing to wait for. In a browser, it goes as
    // with a storage that can't be read: loading ends a moment later, and that is told once.
    let hasHydrated = isServer;
    let latest = 0;
    const rehydrate = async () => {
      if (isServer) return;
      const mine = ++latest;
      tellAll(hydrationListeners);
      // Whoever listens is added after this.
      await null;
      if (mine !== latest) return;
      hasHydrated = true;
      tellAll(finishHydrationListeners);
    };
    const noopApi = createNoopApi(options, {
      rehydrate,
      hasHydrated: () => hasHydrated,
      onHydrate,
      onFinishHydration,
      destroy: () => void latest++,
    });
    inspection = inspect(source, noopApi);
    if (!options.skipHydration) void rehydrate();
    return {
      ...noopApi,
      destroy() {
        noopApi.destroy();
        inspection?.leave();
      },
    };
  }

  let hasHydratedFlag = false;
  /** The first load is over. An app shows its page from there on, and keeps it. */
  let hasEnded = false;
  /** The latest load is the second one after one that failed. The app keeps its page. */
  let isQuiet = false;
  const { onSecondRead } = source as SecondReadSource;
  let isLoading = false;
  /** Those who wait for the end of loading. */
  const loadWaiters = new Set<() => void>();
  const endLoading = () => {
    isLoading = false;
    for (const done of loadWaiters) done();
    loadWaiters.clear();
  };
  let hydrationVersion = 0;
  /** Goes up when `setOptions` changes the version: a new start. */
  let era = 0;
  /** Whether this name was read before: from then on, newer data is from another tab. */
  let hasLoaded = false;
  /** What was there at the start. An app may start with newer data, and keep saving. */
  let accepted: SavedStamp | undefined;
  /** While nobody knows yet what was there at the start. */
  let isAskingStart = false;
  /** The latest question about the start. The answer to an older one doesn't count. */
  let latestQuestion: object | undefined;
  let isOutdated = false;
  /** Something was heard while loading, or before the start was known: look again after. */
  let lookAgain = false;
  /** The end of a load: the result of `migrate` is written, maybe with `retryWrite`. */
  let isWritingBack = false;
  // True while persist-core is driving `source.setState` itself (the hydrate
  // merge) so the subscribe gate can distinguish that notification from a user
  // `setState` during the hydrate window (see `writeAfterLoad`).
  let internalSetState = false;
  // A change can't be written during a hydrate (it would race the storage read): one that
  // waited for the throttle, or one that landed meanwhile. It is scheduled again after
  // settle. Overlapping hydrates share this, since only the last one settles.
  let writeAfterLoad = false;
  /**
   * The last load couldn't read the entry, so there may be a good one. The first save reads
   * again before it replaces that. `again`: that second load has failed as well, and the save
   * goes on. If the save fails too, the next one reads again.
   */
  let hasMissed: boolean | "again" = false;
  /** What was in each saved field then. A later difference is a change of the app. */
  let missedWith: Record<string, unknown[]> | undefined;

  // The partialized slice for the CURRENT source state — shared by
  // `writeToStorage` and the throttle's immediate-removal check.
  const getPersistedSlice = (): TPersistedState => {
    const partialize =
      options.partialize ?? ((s: TState) => s as unknown as TPersistedState);
    return partialize(source.getState());
  };

  // Write-generation counter (sibling of `hydrationVersion`): every top-level
  // write event — setItem, skipPersist removal — starts a new generation, and
  // `destroy()` bumps it too. An in-flight `retryWrite` loop captured an older
  // generation and abandons SILENTLY on mismatch: a stale shrunk state must
  // never clobber fresher state (or resurrect a removed key).
  let writeGeneration = 0;

  /** `undefined` when nobody can say what the storage has. Then the next change is saved. */
  let known: Known | undefined;
  /** While `knowStart` isn't sure yet. */
  let starting: object | undefined;
  let lastTime = 0;
  const store = source.store ?? source;
  /** Each write is later than the one before, so that the time tells which one is there. */
  const nextTime = () => (lastTime = Math.max(Date.now(), lastTime + 1));

  // Envelope built fresh per attempt (retry included): always stamp
  // `timestamp` (cheap, backward compatible) so `maxAge` expiry has a basis;
  // `buster` only when configured — both read at attempt time.
  const buildEnvelope = (
    state: TPersistedState,
    timestamp: number,
  ): StorageValue<TPersistedState> => ({
    state: source.toPlain ? source.toPlain(state) : state,
    version: options.version,
    timestamp,
    ...(options.buster !== undefined ? { buster: options.buster } : {}),
  });

  const attemptWrite = (entry: StorageValue<TPersistedState>) =>
    storage!.setItem(options.name, entry);

  /**
   * What the storage has for this entry. It is `old` itself, if that is the same, and
   * `undefined` when nobody can say. A text has the time of the entry in it. A list
   * leaves it out.
   */
  const formOf = (
    entry: StorageValue<TPersistedState>,
    old?: Form,
  ): Form | undefined => {
    try {
      const text = encodeOf.get(storage!)?.(entry);
      if (typeof text === "string") return text;
      const list = Array.isArray(old) ? old : [];
      return listAll({ ...entry, timestamp: 0 }, list);
    } catch {
      return undefined;
    }
  };

  /** The same for the state of now, if it was written. */
  const formOfState = (
    getSlice: () => TPersistedState,
    { at, form }: Known,
  ): Form | undefined => {
    try {
      const state = getSlice();
      if (options.skipPersist?.(state)) return null;
      return formOf(buildEnvelope(state, at), form);
    } catch {
      return undefined;
    }
  };

  // The `retryWrite` loop, entered only after a first failure with the
  // option configured (contract on the `retryWrite` option JSDoc). Generation
  // checks before every callback invocation and before committing its result
  // keep a superseded loop from writing.
  const retryLoop = async (
    state: TPersistedState,
    firstError: unknown,
    generation: number,
  ): Promise<boolean> => {
    let current = state;
    let error = firstError;
    let errorCount = 0;
    while (true) {
      if (generation !== writeGeneration) return false; // superseded — abandon silently
      // Read at loop time so setOptions can swap it; gone mid-loop = give up.
      const retryWrite = options.retryWrite;
      if (!retryWrite) {
        reportError(error, "write");
        return false;
      }
      errorCount++;
      const next = await retryWrite({ state: current, error, errorCount });
      // Re-check after the (possibly async) callback: a newer write may have
      // landed while the shrunk state was computed — committing it would
      // clobber that fresher state.
      if (generation !== writeGeneration) return false;
      if (next === undefined) {
        reportError(error, "write"); // give up: LAST error, exactly once
        return false;
      }
      current = next;
      try {
        await attemptWrite(buildEnvelope(current, nextTime()));
        return true;
      } catch (nextError) {
        error = nextError;
      }
    }
  };

  // One guarded setItem shared by BOTH write paths (subscribe-write and the
  // post-migrate write-back). Sync fast path: when the first attempt succeeds
  // on a sync backend — or fails with no `retryWrite` (rethrow into
  // writeSafe's plain try/catch) — no promise is allocated; only a failure
  // with `retryWrite` configured enters the async loop machinery.
  // Returns whether the state is in the storage.
  const writeGuarded = (
    state: TPersistedState,
    generation: number,
    canRetry: boolean,
    form: Form | undefined,
  ): boolean | Promise<boolean> => {
    const onFailure = (error: unknown) => {
      if (!options.retryWrite || !canRetry) throw error; // → writeSafe's containment
      return retryLoop(state, error, generation);
    };
    try {
      const entry = buildEnvelope(state, nextTime());
      const result = attemptWrite(entry);
      return know(entry, form, result, onFailure);
    } catch (error) {
      return onFailure(error);
    }
  };

  /**
   * From now on, the storage has this entry, or none. A write that fails never arrives.
   * `form` is the one from the comparison. A text needs the new time.
   */
  const know = (
    entry: StorageValue<TPersistedState>,
    form: Form | undefined,
    result: void | Promise<void>,
    onFailure: (error: unknown) => boolean | Promise<boolean>,
  ): boolean | Promise<boolean> => {
    // A schema writes another entry, and then there is no text for this one yet.
    if (typeof form === "string") form = textOf.get(entry) ?? formOf(entry);
    const mine: Known | undefined =
      form === undefined ? form : { at: entry.timestamp!, form };
    known = mine;
    if (!(result instanceof Promise)) return true;
    if (mine) mine.isOnItsWay = true;
    return result.then(() => {
      if (mine) mine.isOnItsWay = false;
      return true;
    }, onFailure);
  };

  const writeToStorage = (
    canRetry = true,
    getState = getPersistedSlice,
  ): WriteResult | Promise<WriteResult> => {
    const state = getState();
    const form = formOfState(() => state, known ?? NOTHING);
    if (known && !known.isOnItsWay && form === known.form) {
      looking = look(state, canRetry);
      return "unchanged";
    }
    known = undefined;
    const generation = ++writeGeneration;
    // skipPersist semantics are on the option JSDoc (evaluated against the
    // partialized slice). The removal is never retried (`retryWrite` covers
    // setItem only), but it DOES start a new generation above — a stale retry
    // loop must not resurrect a key the removal just deleted.
    if (options.skipPersist?.(state)) {
      const removal = storage!.removeItem(options.name);
      const entry = { state, timestamp: nextTime() };
      return know(entry, null, removal, (error) => {
        throw error;
      });
    }
    return writeGuarded(state, generation, canRetry, form);
  };

  /** The latest look. */
  let looking: Promise<void> | undefined;

  /**
   * Something else has changed, and the state that is saved is still the same. Whether the
   * storage still has it is another question: the app may have deleted it, or another tab
   * may have saved. It asks at once, because an app that deletes the entry after this
   * change doesn't want it back. An answer that took its time is asked for again before a
   * write, since another tab may have saved meanwhile, or the app may have deleted it.
   *
   * `destroy` doesn't stop it. So it writes the state that it was started for, once, and
   * never what the store has become since.
   */
  const look = async (state: TPersistedState, canRetry: boolean) => {
    const mine = known;
    const generation = writeGeneration;
    // A load that has begun since brings what the storage has, whatever that is.
    const isToWrite = (entry: SavedStamp | null | undefined) =>
      mine !== undefined &&
      mine === known &&
      !isLoading &&
      isMissing(mine, entry);
    try {
      const answer = peek();
      const entry = answer instanceof Promise ? await answer : answer;
      if (!isToWrite(entry)) return;
      if (answer instanceof Promise) {
        const again = await peek();
        if (!isToWrite(again) || (entry && !again)) return;
      }
    } catch {
      return; // The next change of anything looks again.
    }
    // A store that changes in place may have changed this state too.
    if (!mine || formOfState(() => state, mine) !== mine.form) return;
    known = undefined;
    void writeSafe(canRetry && generation === writeGeneration, () => state);
  };

  const isMissing = (
    { at, form, isOwed }: Known,
    entry: SavedStamp | null | undefined,
  ) => {
    if (!entry) return form !== null;
    const time = entry.timestamp ?? 0;
    // A newer one is from another tab. There is no news here to replace it.
    if (time !== at) return time < at;
    const { maxAge = Infinity } = options;
    return isOwed || Date.now() - at > maxAge * RENEW_AFTER;
  };

  let saveStatus: SaveStatus = "saved";
  const saveStatusListeners = new Set<(status: SaveStatus) => void>();
  const setSaveStatus = (status: SaveStatus) => {
    if (status === saveStatus) return;
    saveStatus = status;
    for (const listener of saveStatusListeners) {
      try {
        listener(status);
      } catch (error) {
        reportError(error, "write");
      }
    }
  };
  // Only the end of the latest write says something about the latest change.
  let latestWrite: object | undefined;
  let writeOnItsWay: Promise<WriteResult> | undefined;

  const isNewer = (stamp: SavedStamp | null | undefined, known = accepted) =>
    typeof stamp?.version === "number" &&
    stamp.version > (options.version ?? 0) &&
    // Without a timestamp, nobody can tell it from the one that was there at the start.
    !(
      known?.version === stamp.version &&
      (stamp.timestamp ?? known.timestamp) === known.timestamp
    ) &&
    !isAskingStart;

  /** Contract on the `onOutdated` option JSDoc. */
  const becomeOutdated = () => {
    const wasOutdated = isOutdated;
    // Before the status: a listener that changes the store must not save any more.
    isOutdated = true;
    setSaveStatus("failed");
    if (wasOutdated) return;
    cancelPendingWrite();
    writeGeneration++;
    latestWrite = writeOnItsWay = undefined;
    const error = new Error(
      `[persistStore] '${options.name}' was saved by a newer version of the app. This tab saves nothing until it is reloaded.`,
    );
    if (options.onOutdated) {
      try {
        options.onOutdated();
      } catch (thrown) {
        reportError(thrown, "write");
      }
    } else {
      reportError(error, "write");
    }
    inspection?.tell("outdated", error);
  };

  const peek = () =>
    storage!.peek
      ? storage!.peek(options.name)
      : storage!.getItem(options.name);

  /** For a load: what is wrong with the storage is told by the read that follows. */
  const peekSafely = () => {
    try {
      const stamp = peek();
      return stamp instanceof Promise ? stamp.catch(() => null) : stamp;
    } catch {
      return null;
    }
  };

  /** Saving never waits for this. It only finds out whether to stop. */
  const lookForNewer = () => {
    // There is nothing to compare with before the start is known, and a load looks itself.
    lookAgain = isAskingStart || (!hasHydratedFlag && !isWritingBack);
    if (isOutdated || !hasLoaded || lookAgain) return;
    const [version, start, known] = [hydrationVersion, era, accepted];
    const judge = (stamp: SavedStamp | null) => {
      if (
        version === hydrationVersion &&
        start === era &&
        isNewer(stamp, known)
      )
        becomeOutdated();
    };
    try {
      const stamp = peek();
      if (stamp instanceof Promise) stamp.then(judge, () => {});
      else judge(stamp);
    } catch {
      // Only a look. The next load or write reports what is wrong with the storage.
    }
  };

  // Contain write throws/rejections: a sync `setItem` quota throw or an async
  // `setItem` rejection must never propagate through the effect flush into the
  // caller's `setState` (nor a throwing `retryWrite` out of the retry loop).
  // Route to `onError`, else the (dev-only) `console.error` fallback in
  // `reportError` — a failing write always leaves a signal in dev. Returns the
  // in-flight promise so the post-migrate write-back can await settlement.
  const writeSafe = (
    canRetry = true,
    getState?: () => TPersistedState,
  ): WriteResult | Promise<WriteResult> => {
    if (isOutdated) {
      setSaveStatus("failed");
      return false;
    }
    const current = (latestWrite = {});
    const start = era;
    const end = (result: WriteResult): WriteResult => {
      // It has our version now, so whatever is newer from here on is from another tab.
      // `accepted` stays: a slow look that began before can still find that entry.
      if (result === true && start === era) hasLoaded = true;
      // What is there from now on is this tab's own. Otherwise, it is still the unread one.
      if (hasMissed) hasMissed = result !== true;
      if (current === latestWrite) {
        writeOnItsWay = undefined;
        if (throttleTimer === undefined)
          setSaveStatus(result ? "saved" : "failed");
        if (result === true) inspection?.tell("saved");
      }
      return result;
    };
    const fail = (error: unknown): WriteResult => {
      reportError(error, "write");
      return end(false);
    };
    try {
      const result = writeToStorage(canRetry, getState);
      if (!(result instanceof Promise)) return end(result);
      writeOnItsWay = result.then(end, fail);
      setSaveStatus("saving");
      return writeOnItsWay;
    } catch (error) {
      return fail(error);
    }
  };

  // Trailing-only throttle for subscribe-writes (`throttleMs`). One plain
  // setTimeout handle: the first eligible setState schedules it, calls during
  // the window coalesce, and the flush calls `writeSafe` — which reads
  // `source.getState()` at execution, so the LATEST state wins for free.
  let throttleTimer: ReturnType<typeof setTimeout> | undefined;

  const cancelPendingWrite = () => {
    if (throttleTimer === undefined) return;
    clearTimeout(throttleTimer);
    throttleTimer = undefined;
  };

  // Write a pending throttled change NOW — one plain attempt so no data is lost at
  // teardown. It bypasses the retryWrite loop: destroy()'s generation bump would abandon
  // the loop silently, and the error would never reach `onError`.
  const writePendingAtTeardown = () => {
    if (throttleTimer === undefined) return;
    cancelPendingWrite();
    // Nobody knows yet what is there.
    if (!isLoading) writeSafe(false);
  };

  // Subscribe-write entry point: immediate without `throttleMs`; otherwise
  // trailing throttle — EXCEPT skipPersist removals, which stay immediate (a
  // reset-to-default must drop the key now) and cancel any pending write (the
  // removal supersedes the older state it would have flushed).
  const scheduleWrite = () => {
    if (hasMissed === true && !isOutdated) {
      // Something that isn't saved is no reason to read again, and none to write either.
      if (
        known &&
        !known.isOnItsWay &&
        formOfState(getPersistedSlice, known) === known.form
      )
        return setSaveStatus("saved");
      void hydrate(true);
      // It has found a newer version at once.
      if (!isLoading) return;
      // See `keepChanges`. With nothing there, this is saved.
      writeAfterLoad = true;
      setSaveStatus("saving");
      return;
    }
    if (options.throttleMs === undefined || isOutdated) {
      writeSafe();
      return;
    }
    let isNow = true;
    try {
      isNow = !!options.skipPersist?.(getPersistedSlice());
    } catch {
      // The write meets the same error, and tells it. Here, it would break the app's code.
    }
    if (isNow) {
      cancelPendingWrite();
      writeSafe(); // takes writeToStorage's removeItem branch
      return;
    }
    // Every coalesced setState supersedes older in-flight work NOW, not at
    // flush time — the retryWrite contract ("a newer setState abandons an
    // in-flight retry loop") must hold even while the newer state sits in
    // the timer, or a stale shrunk payload could land mid-window.
    writeGeneration++;
    setSaveStatus("saving");
    if (throttleTimer !== undefined) return; // coalesce into the pending flush
    throttleTimer = setTimeout(() => {
      throttleTimer = undefined;
      // Re-check the hydration gate at FLUSH time: a rehydrate may have
      // started inside the window (crossTab / manual), and a stale flush
      // mid-hydration would race the storage read (subscribe-writes are
      // gated on `hasHydrated` — the gate applies when the write happens,
      // not when it was scheduled). The pending state is safely dropped:
      // hydrate is about to overwrite in-memory state anyway.
      if (!hasHydratedFlag) return;
      writeSafe();
    }, options.throttleMs);
  };

  // Retain the source subscription + registry unregister so `destroy()` can
  // detach both — otherwise a non-singleton persisted store (created per
  // mount/scope) leaks a subscription + registry entry per mount and keeps
  // writing after unmount.
  const sourceSubscription = source.subscribe(() => {
    // The persist-core-driven merge is not a user write.
    if (internalSetState) return;
    // Nor is the load of another part of this store, or one that the store tells of later.
    // It must not save what this tab has, since another tab may have saved something newer.
    if (
      (starting ? merging === store : loading.has(store)) &&
      (known
        ? !known.isOnItsWay &&
          formOfState(getPersistedSlice, known) === known.form
        : starting)
    )
      return;
    if (starting) {
      known = starting = undefined;
      inspection?.forgetStart();
    }
    if (!hasHydratedFlag) {
      // A user setState during an async hydrate — the gate drops it (a stale
      // flush would race the storage read); re-scheduled after settle.
      writeAfterLoad = true;
      if (isLoading && !isOutdated) setSaveStatus("saving");
      return;
    }
    scheduleWrite();
  });

  /** Whatever it throws, the load, the clear or `destroy()` that asks for it goes on. */
  const tellNow = () => {
    try {
      sourceSubscription?.tellNow?.();
    } catch (error) {
      reportError(error, "write");
    }
  };

  /**
   * Forget what waits to be written: it is older than a clear, or than the reset that
   * another tab has asked for.
   */
  const forgetChanges = () => {
    cancelPendingWrite();
    writeAfterLoad = hasMissed = false;
    writeGeneration++;
    latestWrite = writeOnItsWay = undefined;
    // An old tab saves nothing, also when there is nothing that waits.
    setSaveStatus(isOutdated ? "failed" : "saved");
  };

  /**
   * What the store becomes in `work` is no change of the app. Another part of the store
   * still saves it, if it is one of its own fields that has changed.
   */
  const quietly = (work: () => void) => {
    // Mark this as persist-core's own setState so the subscribe gate doesn't
    // record it as a user write to re-schedule (the merge is not a write event).
    internalSetState = true;
    merging = store;
    loading.add(store);
    try {
      work();
    } finally {
      internalSetState = false;
      merging = undefined;
      // Some stores, such as Valtio, tell it only after this.
      setTimeout(() => loading.delete(store), 0);
    }
  };

  /**
   * Another tab has removed the entry, and `onCrossTabRemove` may put the store back to the
   * defaults. That is no news: the other tab may have saved something newer since, and a
   * write or a removal would replace it.
   */
  const reset = async (onRemove: () => void) => {
    tellNow();
    const { at } = NOTHING;
    const version = hydrationVersion;
    const before = formOfState(getPersistedSlice, NOTHING);
    try {
      quietly(onRemove);
    } catch (error) {
      reportError(error, "crossTab");
    }
    const form = formOfState(getPersistedSlice, { at, form: before ?? null });
    // An outdated tab saves nothing anyway, and goes on saying so.
    const isReset = !isOutdated && (form === undefined || form !== before);
    if (isReset) {
      known = form === undefined ? form : { at, form };
      starting = undefined;
      forgetChanges();
    }
    if (version !== hydrationVersion) return;
    // A load that is on its way may have read what was removed. And there may be an entry
    // again, also one that this tab has saved before it heard of the removal.
    if (isLoading) return hydrate(isQuiet);
    if (!isReset) return;
    const [mine, generation] = [known, writeGeneration];
    const entry = await peekSafely();
    if (!entry || version !== hydrationVersion || known !== mine) return;
    const isStillReset = mine
      ? formOfState(getPersistedSlice, mine) === mine.form
      : generation === writeGeneration;
    if (isStillReset) return hydrate();
    // A change since the reset is newer than the entry, and waits to be saved. If it is
    // taken back before that, this is one to save, too.
    known = undefined;
  };

  // Cross-tab listener (behavioral contract documented on the `crossTab`
  // option). Guard mirrors TanStack DB's `local-storage.ts` reference:
  // `event.key === name` AND `event.storageArea === raw backend` — the codec
  // wrapper hides the raw `Storage`, so `createStorage` re-exposes it as
  // `PersistStorage.raw`; without it (hand-rolled storage) matching is
  // key-only. No target resolvable (SSR / no window) → silently skip.
  let crossTabListener: ((event: CrossTabStorageEvent) => void) | undefined;
  let crossTabTarget: CrossTabEventTarget | undefined;
  if (options.crossTab) {
    const target: CrossTabEventTarget | undefined =
      options.crossTabEventTarget ??
      (typeof window !== "undefined" &&
      typeof window.addEventListener === "function"
        ? (window as unknown as CrossTabEventTarget)
        : undefined);
    if (target) {
      crossTabListener = (event) => {
        if (event.key !== options.name) return;
        const raw = storage?.raw;
        if (
          raw !== undefined &&
          event.storageArea != null &&
          event.storageArea !== raw
        ) {
          return;
        }
        // Key REMOVED in the other tab: rehydrate can't express "reset"
        // (`getItem → null` keeps current state), so `onCrossTabRemove` owns
        // removal semantics. Read from `options` at event time so
        // `setOptions` can swap it. Without the callback, fall back to
        // rehydrate — the documented keep-state divergence.
        if (event.newValue === null && options.onCrossTabRemove) {
          void reset(options.onCrossTabRemove);
          return;
        }
        void hydrate(false, true);
      };
      target.addEventListener("storage", crossTabListener);
      crossTabTarget = target;
    }
  }

  // Another tab may have saved with a newer version of the app. `localStorage` tells the
  // other tabs. For the rest, look when someone comes back: people use one tab at a time.
  const hearStorage = (event: Event) => {
    if ((event as StorageEvent).key === options.name) lookForNewer();
  };
  let lastLook = -Infinity;
  const comeBack = ({ timeStamp }: Event) => {
    if (
      typeof document !== "undefined" &&
      document?.visibilityState === "hidden"
    ) {
      return;
    }
    // A tab that is shown again gets the focus too. Once is enough for both.
    if (timeStamp - lastLook < 100) return;
    lastLook = timeStamp;
    lookForNewer();
  };
  const listening = [
    ...(typeof window === "undefined"
      ? []
      : [
          options.crossTab
            ? undefined
            : listenWeakly(window, "storage", hearStorage),
          listenWeakly(window, "focus", comeBack),
        ]),
    typeof document === "undefined"
      ? undefined
      : listenWeakly(document, "visibilitychange", comeBack),
  ];

  // Expiry runs BEFORE version/migrate — expired data is never migrated.
  // Both maxAge and buster misses collapse to "no stored state", so hydrate
  // keeps the current state (contracts on the `maxAge` / `buster` options).
  const isStoredExpired = (stored: StorageValue<TPersistedState>): boolean => {
    if (
      options.maxAge !== undefined &&
      Date.now() - (stored.timestamp ?? 0) > options.maxAge
    ) {
      return true;
    }
    return options.buster !== undefined && stored.buster !== options.buster;
  };

  // Resolve a non-expired stored payload into the state to merge, running
  // `migrate` when versions differ. `state: undefined` = nothing usable
  // (version mismatch without a migrate fn — reported, not thrown).
  const resolveStoredState = async (
    stored: StorageValue<TPersistedState>,
  ): Promise<{ state: TPersistedState | undefined; migrated: boolean }> => {
    if (
      typeof stored.version === "number" &&
      stored.version !== options.version
    ) {
      if (options.migrate) {
        return {
          state: await options.migrate(stored.state, stored.version),
          migrated: true,
        };
      }
      reportError(
        new Error(
          `[persistStore] State loaded from storage couldn't be migrated — no migrate function provided`,
        ),
        "migrate",
      );
      return { state: undefined, migrated: false };
    }
    return { state: stored.state, migrated: false };
  };

  // Expiry classification (runs before version/migrate — see isStoredExpired):
  // `live` is the payload to resolve, `null` when nothing usable was stored.
  // `!= null` (not `!== null`) — tolerate out-of-contract storages whose
  // getItem resolves `undefined`; both count as "no stored state".
  const partitionExpired = (
    stored: StorageValue<TPersistedState> | null | undefined,
  ): { expired: boolean; live: StorageValue<TPersistedState> | null } => {
    const expired = stored != null && isStoredExpired(stored);
    return { expired, live: stored != null && !expired ? stored : null };
  };

  /**
   * People use the app while it reads for the second time. What they have changed since the
   * first one stays, if the storage has nothing else in any of these fields. Otherwise what
   * is saved wins as a whole, as in every load: half of a change could be an id whose entry
   * is gone. A `merge` of the app decides for itself.
   *
   * Called with `{}` after the first one, it only remembers what is in each field.
   */
  const keepChanges = <T>(saved: T): T => {
    if (kindOf(saved) !== "object") return saved;
    const before = missedWith;
    const now: Record<string, unknown[]> = {};
    const rest = { ...saved } as Record<string, unknown>;
    missedWith = undefined;
    try {
      const { state } = buildEnvelope(getPersistedSlice(), 0);
      for (const [key, value] of Object.entries(state as object)) {
        const was = before?.[key];
        now[key] = listAll(value, was);
        if (now[key] === was) continue;
        if (key in rest && listAll(rest[key], was) !== was) return saved;
        delete rest[key];
      }
      missedWith = now;
      return rest as T;
    } catch {
      return saved; // Nobody can look into it, such as an object of a class.
    }
  };

  // Merge step: land the resolved state into the source via the configured
  // merge (default shallow spread). `undefined` = nothing usable — the source
  // keeps its current/initial state.
  const applyResolvedState = (migratedState: TPersistedState | undefined) => {
    if (migratedState === undefined) return;
    const merge = options.merge ?? shallowSpreadMerge;
    quietly(() =>
      source.setState(() => merge(migratedState, source.getState())),
    );
  };

  /**
   * At the start and after `clearStorage`, nobody has changed anything that isn't saved.
   * That state is read a moment later: an effect of Vue, MobX or signals that attaches a
   * store or clears its storage would run again with each change of what is read in it.
   *
   * The state may have changed until then, and some stores tell that a moment later still.
   * So whatever is told before the second moment is over is a change, except for what
   * a store tells while another part of it loads.
   */
  const knowStart = (at: number) => {
    known = undefined;
    const mine = (starting = {});
    void Promise.resolve()
      .then(() => {
        if (starting !== mine) return;
        const form = formOfState(getPersistedSlice, { at, form: null });
        known = form === undefined ? form : { at, form };
      })
      .then(() => {
        if (starting === mine) starting = undefined;
      });
  };

  /** What a load has found. Asked before the merge, which may change it in place. */
  const readKnown = (
    stored: StorageValue<TPersistedState>,
  ): Known | undefined => {
    const text = encodeOf.has(storage!) ? textOf.get(stored) : undefined;
    const form = text ?? formOf(stored);
    return form === undefined ? form : { at: stored.timestamp ?? 0, form };
  };

  /** `merge`, a codec or a schema may have made something else of what was loaded. */
  const knowLoaded = (loaded: Known | undefined) => {
    known = undefined;
    const form = loaded && formOfState(getPersistedSlice, loaded);
    if (!loaded || form === undefined) return;
    if (form === loaded.form) known = loaded;
    // A change that came in while it loaded is saved now. The rest waits for a change.
    else if (!writeAfterLoad) known = { ...loaded, form, isOwed: true };
  };

  // Shared finish/fail epilogue: flip
  // the flag, notify finish-hydration listeners. Failed hydrate still ends
  // hydration — flip the flag or subscribe-writes stay gated forever.
  // The flag flips BEFORE the callbacks run, so that they see the end of it.
  const settleHydration = () => {
    hasHydratedFlag = hasEnded = true;
    endLoading();
    if (lookAgain) lookForNewer();
    if (isQuiet) onSecondRead?.(false);
    else tellAll(finishHydrationListeners);
  };

  // Returns the hydrate promise so `rehydrate()` (and the initial hydrate) can
  // be awaited — mirrors zustand's `rehydrate: () => hydrate()` thenable chain.
  // The `hydrationVersion` race-guard early-returns resolve the promise without
  // flipping `hasHydratedFlag`; a winning rehydrate owns that flip. The step
  // helpers above are sync (or awaited in place) on purpose so every guard
  // sits directly at an await boundary — no state mutation can slip between
  // an await and its guard.
  const rememberStart = (stored: SavedStamp | null | undefined) => {
    // A copy, as a storage may hand out the object that it changes later.
    const accept = (stamp: SavedStamp | null | undefined) => {
      accepted = stamp
        ? { version: stamp.version, timestamp: stamp.timestamp }
        : undefined;
    };
    hasLoaded = true;
    accept(stored);
    // The second read has looked already, and what comes after it wasn't there at the start.
    if (stored || isQuiet || !storage?.peek) return;
    // Nothing usable, but there may be an entry that a schema rejects. Loading doesn't
    // wait for the answer, and until then nobody can say that something is newer.
    // A reload in between doesn't change what was there, so its answer still counts.
    const question = (latestQuestion = {});
    const answer = (stamp: SavedStamp | null) => {
      if (question !== latestQuestion) return;
      isAskingStart = false;
      accept(stamp);
      if (lookAgain) lookForNewer();
    };
    try {
      const stamp = peek();
      if (!(stamp instanceof Promise)) return answer(stamp);
      isAskingStart = true;
      stamp.then(answer, () => answer(null));
    } catch {
      // The load has told what is wrong with the storage.
    }
  };

  const scheduleWaitingWrite = () => {
    // A listener may have begun another load, which sees to it when it ends.
    if (!writeAfterLoad || isLoading) return;
    writeAfterLoad = false;
    scheduleWrite();
  };

  const hydrate = async (
    isSecond = false,
    isFromTab = false,
  ): Promise<void> => {
    if (!storage) return;
    tellNow();

    const currentVersion = ++hydrationVersion;
    hasHydratedFlag = isWritingBack = false;
    isQuiet = isSecond;
    if (!isLoading) writeAfterLoad = false;
    isLoading = true;
    // A pending throttled write predates this hydrate — cancel it (a stale
    // flush must not race the storage read), but REMEMBER it: the state it
    // captured is still current post-merge, and a rehydrate that finds nothing
    // usable would silently strand it until the next setState.
    if (throttleTimer !== undefined) writeAfterLoad = true;
    cancelPendingWrite();
    // Supersede any in-flight retryWrite loop for the same reason: its
    // captured pre-hydration state must not commit AFTER this hydrate merges
    // fresher storage state (the loop abandons silently at its next
    // generation check). The migrate write-back and the re-scheduled pending
    // write below capture fresh generations of their own.
    writeGeneration++;

    // Distinguish a throwing user `migrate()` (phase "migrate") from storage
    // read failures (phase "hydrate") in the shared catch.
    let errorPhase: "hydrate" | "migrate" = "hydrate";
    let hasRead = false;

    try {
      if (isQuiet) onSecondRead?.(true);
      else tellAll(hydrationListeners);

      const { name } = options;
      const start = era;
      // A save that ends meanwhile doesn't count: this may read what was there before it.
      const isReload = hasLoaded;
      // The second read, too: this tab was open before, whatever was there at its start.
      const isLate = isReload || isQuiet;
      lookAgain = isAskingStart;
      // A tab that has loaded before looks first: `maxAge`, `buster` and the clean-up of
      // a codec would delete the newer data.
      let first = isLate ? peekSafely() : null;
      // No `await` for localStorage, so that a load takes no longer than before.
      if (first instanceof Promise) first = await first;
      if (currentVersion !== hydrationVersion) return;
      if (isLate && start === era && isNewer(first)) {
        becomeOutdated();
        settleHydration();
        return;
      }
      const onBroken = (error: unknown) => {
        if (currentVersion === hydrationVersion) reportError(error, "hydrate");
      };
      const stored = await storage!.getItem(name, onBroken);
      if (currentVersion !== hydrationVersion) return;
      hasRead = true;
      hasMissed = false;
      if (isLate && start === era && isNewer(stored)) {
        becomeOutdated();
        settleHydration();
        return;
      }
      if (!isReload && start === era) rememberStart(stored);

      const { expired, live: found } = partitionExpired(stored);
      let live = found;
      if (expired) {
        await storage!.removeItem(options.name);
        if (currentVersion !== hydrationVersion) return;
      }

      errorPhase = "migrate";
      let resolved = live
        ? await resolveStoredState(live)
        : { state: undefined, migrated: false };
      errorPhase = "hydrate";

      if (currentVersion !== hydrationVersion) return;

      // `migrate` may take its time, and its result is written back. A newer version may
      // have saved in the meantime, or another tab may have cleared, as at a logout.
      if (resolved.migrated) {
        lookAgain = false;
        let stamp: SavedStamp | null = live;
        try {
          // The look says the same of a broken entry and of none. A load tells of the first.
          stamp = (await peek()) ?? (await storage!.getItem(name, onBroken));
        } catch {
          // Only a look. The entry was there a moment ago.
        }
        if (currentVersion !== hydrationVersion) return;
        if (start === era && isNewer(stamp)) {
          becomeOutdated();
          settleHydration();
          return;
        }
        if (!stamp) {
          live = null;
          resolved = { state: undefined, migrated: false };
        }
      }

      const loaded = live ? readKnown(live) : undefined;
      // Another tab may save what this one knows already, such as the state that both have
      // started with. That is no news, and a change that waits here stays.
      const isNews =
        !isFromTab ||
        resolved.migrated ||
        !live ||
        !known ||
        known.isOnItsWay ||
        formOf({ ...live, timestamp: known.at }, known.form) !== known.form;
      if (isNews)
        applyResolvedState(
          isQuiet && options.merge === shallowSpreadMerge
            ? keepChanges(resolved.state)
            : resolved.state,
        );
      if (resolved.migrated) known = undefined;
      else if (!isNews) {
        known = loaded;
        // A change from before the first load, with `skipHydration`, waits nowhere yet.
        // Later, only a change saves, or it would replace a newer one of the other tab.
        writeAfterLoad ||=
          !hasEnded &&
          !!loaded &&
          formOfState(getPersistedSlice, loaded) !== loaded.form;
      } else if (live && resolved.state !== undefined) knowLoaded(loaded);
      // Otherwise there was nothing to use, and what was known before is still right.

      if (resolved.migrated) {
        // State already hydrated + merged — a failing write-back is a "write"
        // error, not a failed hydration; `writeSafe` contains + reports it
        // (running the `retryWrite` loop when configured) and hydration
        // finishes normally. Not throttled — the write-back is one-shot.
        isWritingBack = true;
        await writeSafe();
        // A later load may be writing back by now.
        if (currentVersion === hydrationVersion) isWritingBack = false;
      }

      if (currentVersion !== hydrationVersion) return;

      // A version nobody can migrate says nothing here: its error is told already.
      if (resolved.state !== undefined) inspection?.tell("loaded");
      else if (!live) inspection?.tell(expired ? "expired" : "empty");
      settleHydration();
      // Re-schedule the write this hydrate cancelled on entry, OR a user
      // setState that the subscribe gate dropped during the async window: the
      // state it captured is still the current state (post-merge), and dropping
      // it would leave storage stale until the next setState.
      scheduleWaitingWrite();
    } catch (error: unknown) {
      if (currentVersion !== hydrationVersion) return;
      // `rehydrate()` may fail as often as it likes, and the save still reads again.
      hasMissed = !hasRead && (isQuiet ? "again" : true);
      reportError(error, errorPhase);
      // A throw AFTER settleHydration (such as from `partialize`) is report-only:
      // `hasHydratedFlag` is this invocation's settled-sentinel (the version guard
      // above excludes a newer hydrate's flag reset).
      if (hasHydratedFlag) return;
      // The storage may have thrown at once. Whoever listens is added after that.
      await null;
      if (currentVersion !== hydrationVersion) return;
      if (!isQuiet) missedWith = undefined;
      if (hasMissed === true && !writeAfterLoad) keepChanges({});
      settleHydration();
      scheduleWaitingWrite();
    }
  };

  /**
   * What a load has read before a clear is gone. So it stops at the race guard after its
   * next answer: it says nothing about a newer version, and removes and migrates nothing.
   * Loading is over, a moment later: `clearStorage` calls no listener, and reads no store.
   */
  const endClearedLoad = () => {
    const version = ++hydrationVersion;
    isWritingBack = false;
    void Promise.resolve().then(() => {
      if (version !== hydrationVersion) return;
      if (!hasLoaded) rememberStart(null);
      settleHydration();
      scheduleWaitingWrite();
    });
  };

  // Register the clear callback only when a `registry` is wired. The closure
  // reads `api` (declared just below) only when invoked during
  // `registry.clearAll()` — long after `api` is bound — so the forward
  // reference is safe.
  const unregisterClear = options.registry?.register(() => api.clearStorage());

  /** Any option, also the storage, which the devtools swap to try what a full one does. */
  const change = (
    newOptions: Partial<PersistOptions<TState, TPersistedState>>,
  ) => {
    // Skip explicit `undefined` entries so `{ merge: undefined }` can't
    // clobber the default — only real values win.
    const isOtherVersion =
      newOptions.version !== undefined &&
      newOptions.version !== options.version;
    if (isOtherVersion) {
      hasLoaded = isOutdated = isAskingStart = false;
      accepted = latestQuestion = undefined;
      era++;
    }
    options = mergeDefined(options, newOptions);
    if (newOptions.storage) {
      storage = newOptions.storage;
    }
  };

  const api: PersistApi<TState, TPersistedState> = {
    setOptions(newOptions) {
      const other: Partial<PersistOptions<TState, TPersistedState>> =
        newOptions;
      for (const key of FIXED_OPTIONS) {
        if (other[key] === undefined || other[key] === options[key]) continue;
        throw new Error(
          `[persistStore] \`${key}\` of '${options.name}' is fixed from the start. Call destroy(), then attach the store again. For another user: https://stainless-code.com/persist/guides/several-users`,
        );
      }
      change(newOptions);
    },
    async flush() {
      tellNow();
      let hasWaited = false;
      while (true) {
        if (isLoading) {
          await new Promise<void>((resolve) => loadWaiters.add(resolve));
          continue;
        }
        if (throttleTimer !== undefined) {
          cancelPendingWrite();
          writeSafe();
        }
        if (looking) {
          const mine = looking;
          await mine;
          if (looking === mine) looking = undefined;
          continue;
        }
        // Valtio and Pinia tell their last change only in a moment.
        if (!hasWaited) {
          hasWaited = true;
          await null;
          continue;
        }
        if (saveStatus !== "saving" || !writeOnItsWay)
          return hasHydratedFlag && saveStatus === "saved";
        await writeOnItsWay;
      }
    },
    getSaveStatus: () => saveStatus,
    onSaveStatus(fn) {
      saveStatusListeners.add(fn);
      return () => saveStatusListeners.delete(fn);
    },
    clearStorage() {
      // Cancel any pending throttled write + supersede in-flight retryWrite
      // before removing the key — otherwise a pending timer or retry loop
      // resurrects the key after the clear (also affects registry.clearAll()).
      tellNow();
      forgetChanges();
      if (isLoading) endClearedLoad();
      // A write that is still on its way is older than this.
      knowStart(nextTime());
      const removal = storage?.removeItem(options.name);
      if (!inspection) return removal;
      const { tell } = inspection;
      if (removal instanceof Promise)
        return removal.then(() => tell("cleared"));
      tell("cleared");
      return removal;
    },
    rehydrate: () => hydrate(),
    hasHydrated: () => hasEnded,
    onHydrate,
    onFinishHydration,
    getOptions: () => options,
    destroy() {
      inspection?.leave();
      tellNow();
      sourceSubscription.unsubscribe();
      unregisterClear?.();
      for (const listener of listening) listener?.stop();
      if (crossTabListener && crossTabTarget) {
        crossTabTarget.removeEventListener("storage", crossTabListener);
      }
      // Flush any pending throttled write FIRST (no data lost at teardown),
      // THEN bump the cancellation counters below. `noRetry`: the flush must
      // not enter the retryWrite loop — the generation bump below would
      // abandon it silently and a teardown-flush failure would never reach
      // `onError`; the direct attempt reports it.
      writePendingAtTeardown();
      // Cancel any in-flight hydrate via the existing race guard — otherwise a
      // pending async getItem/migrate would still setState, flip the flag, and
      // (on the migrated path) re-write the storage key after teardown.
      hydrationVersion++;
      // Nor may the answer about the start look for a newer version any more.
      latestQuestion = undefined;
      endLoading();
      // Supersede any in-flight retryWrite loop — it abandons silently at its
      // next generation check instead of writing after teardown.
      writeGeneration++;
    },
  };

  inspection = inspect(
    source,
    { ...api, setOptions: change },
    {
      getStorage: () => storage,
      isOutdated: () => isOutdated,
      isOwnMerge: () => options.merge !== shallowSpreadMerge,
      save() {
        known = undefined;
        if (hasHydratedFlag) writeSafe();
      },
    },
  );

  knowStart(NOTHING.at);
  // After the devtools know the store, so that they hear of the first load too.
  if (!options.skipHydration) {
    void hydrate();
  }

  return api;
}
