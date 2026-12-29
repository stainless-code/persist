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
   * Write time, stamped on every write. So it is the time of the last change of what is
   * saved, since nothing is written without one. Basis for `maxAge` expiry on hydrate;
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
  getItem: (
    name: string,
  ) => StorageValue<S> | null | Promise<StorageValue<S> | null>;
  setItem: (name: string, value: StorageValue<S>) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
  /**
   * Which version is saved, also when this app can't read its state. It must change
   * nothing: no validation, no clean-up. A tab uses it to find out that a newer version
   * of the app has saved, and whether what it has saved is still there when something else
   * changes. Return the `timestamp` too, or an app that started with newer data can miss
   * the next save, and every change of anything is written. `createStorage` has it, and a
   * wrapper passes it on. Without it, `getItem` is asked.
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
   * When off, a corrupt payload hydrates to nothing and stays in storage.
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
   * tests), `persistSource` returns a no-op `PersistApi`. For `Set`/`Map`/
   * `Date` round-trips pass `createSerovalStorage` (from `./codecs/seroval`).
   * @default JSON-encoded `localStorage` (`createJSONStorage`)
   */
  storage?: PersistStorage<TPersistedState>;
  /**
   * Project `TState` to the slice that should be persisted. A change that leaves this
   * slice as it was writes nothing. It is compared by what the codec makes of it, so the
   * same object with something else inside is a change, and a new object with the same
   * inside is none.
   * @default identity — the full state is persisted
   */
  partialize?: (state: TState) => TPersistedState;
  /**
   * Called at the start of every (re)hydrate with the pre-hydration state.
   * Optionally returns a callback invoked when that hydrate settles —
   * `(state, undefined)` on success, `(undefined, error)` on failure.
   */
  onRehydrateStorage?: (
    state: TState,
  ) => ((state?: TState, error?: unknown) => void) | void;
  /**
   * Schema version stamped on every write. A stored payload with a different
   * version goes through {@link migrate} on hydrate.
   * @default 0
   */
  version?: number;
  /**
   * Transform persisted state from an older version to the current one.
   * Without it, a version mismatch isn't loaded (reported to `onError`, phase
   * `"migrate"`), and the entry stays until something that is saved changes, as
   * after any load that fails. For "old values are simply wrong, don't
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
   * @default shallow spread of persisted over current (`persistAtom` replaces
   * instead — a spread would corrupt primitive atom values)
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
   * persisted slice still equals the default. It is removed once, and an entry
   * that another tab saves later stays. When combined with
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
   * never propagate into the caller's `setState` regardless.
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
   * callback. Without it, removal events fall back to `rehydrate()` and the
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
   * Max age in ms, since the last change of what is saved. Neither a load nor a
   * change of something else starts it again. On hydrate, a payload older than
   * this (by its `timestamp` stamp — a payload without one counts as expired) is
   * treated as absent and the key removed, so the store keeps its current/initial
   * state.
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
   * awaited) so no coalesced state is silently dropped.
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
 * A store as `@stainless-code/persist-devtools` sees it.
 * @internal
 */
export interface InspectedStore {
  source: PersistableSource<any>;
  api: PersistApi<any, any>;
  /** The state before anything was loaded. */
  initial: unknown;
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
   * Merge new options (explicit `undefined` entries are ignored). Structural
   * options wired at create time — `registry`, `crossTab`,
   * `crossTabEventTarget` — are NOT re-wired here: passing them after creation
   * updates `getOptions()` but attaches no listener / registration.
   */
  setOptions: (
    options: Partial<PersistOptions<TState, TPersistedState>>,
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
  /** Remove this store's key from storage (state stays in memory). */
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
  /** `false` while a (re)hydrate is in flight; subscribe-writes are gated on it. */
  hasHydrated: () => boolean;
  /** Listen for hydration START (per (re)hydrate). Returns an unsubscribe fn. */
  onHydrate: (fn: (state: TState) => void) => () => void;
  /** Listen for hydration END — success or failure. Returns an unsubscribe fn. */
  onFinishHydration: (fn: (state: TState) => void) => () => void;
  getOptions: () => PersistOptions<TState, TPersistedState>;
  /**
   * Full teardown: detach the source subscription, remove the cross-tab
   * listener, unregister from the clear registry, FLUSH any pending
   * throttled write (one immediate attempt, initiated at teardown — an async
   * backend's `setItem` is fired, not awaited; see
   * {@link PersistOptions.throttleMs}), and cancel any in-flight hydrate and
   * {@link PersistOptions.retryWrite} loop. Required for non-singleton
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
  subscribe: (listener: () => void) => { unsubscribe: () => void };
  /**
   * Turn what is about to be written, the result of `partialize`, into plain data.
   * You need it if your store wraps its values in proxies, because IndexedDB
   * can't save those.
   */
  toPlain?: <T>(slice: T) => T;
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

type Encode = (entry: StorageValue<any>) => unknown;

/** What a storage has for an entry, and what it would have for another one. */
interface Written {
  raw: unknown;
  encode: Encode;
}

/** By entry, so that a wrapper that passes an entry on needs to know nothing of it. */
const writtenAs = /* @__PURE__ */ new WeakMap<object, Written>();

/**
 * For a wrapper that makes another entry of one: both are the same one in the storage.
 * `change` is what the wrapper does to an entry before it is written. Returns `entry`.
 * @internal
 */
export function linkEntry<T extends object>(
  entry: T,
  other: object,
  change: <S>(entry: StorageValue<S>) => StorageValue<S>,
): T {
  const { encode, raw } = writtenAs.get(other) ?? {
    encode: <S>(value: S) => value,
    raw: other,
  };
  writtenAs.set(entry, { raw, encode: (value) => encode(change(value)) });
  return entry;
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

  /** The last text, to tell without decoding that it is still there. */
  let latest: { raw: TRaw; stamp: SavedStamp } | undefined;
  const encode = (value: StorageValue<S>) => codec.encode(value);
  const note = <T extends SavedStamp>(value: T, raw: TRaw): T => {
    if (typeof value !== "object" || value === null) return value;
    writtenAs.set(value, { raw, encode });
    if (typeof raw === "string") {
      const stamp = { version: value.version, timestamp: value.timestamp };
      writtenAs.set(stamp, { raw, encode });
      latest = { raw, stamp };
    }
    return value;
  };

  const parseStored = (
    name: string,
    raw: TRaw | null,
  ): StorageValue<S> | null => {
    if (raw === null) return null;
    try {
      return note(codec.decode(raw), raw);
    } catch (error) {
      // Wrong-lane / programmer decode errors must surface — not clearCorrupt.
      if (error instanceof PersistDecodeRethrowError) throw error;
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

  return {
    getItem(name) {
      const raw = storage.getItem(name) ?? null;
      if (raw instanceof Promise) {
        return raw.then((value) => parseStored(name, value ?? null));
      }
      return parseStored(name, raw);
    },
    setItem(name, value) {
      const raw = codec.encode(value);
      note(value, raw);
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
          return note(codec.peek ? codec.peek(raw) : codec.decode(raw), raw);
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

/**
 * Default merge: shallow-spread persisted over current. Single definition
 * referenced by both the options initializer and the hydrate fallback.
 */
const shallowSpreadMerge = <TState>(
  persistedState: unknown,
  currentState: TState,
): TState => ({
  ...currentState,
  ...(persistedState as Partial<TState>),
});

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
    (isList ? new Array(value.length) : {}) as Record<PropertyKey, unknown>,
  );
  const from = value as Record<PropertyKey, unknown>;
  const keys = Object.keys(value);
  // By number, a long list is a lot quicker.
  const isDense = isList && keys.length === value.length;
  for (let i = 0; i < keys.length; i++) {
    const key = isDense ? i : keys[i]!;
    copy[key] = copyPlain(from[key], seen);
  }
  return copy as T;
}

/** Stops a quick look at two values after this many objects. */
const QUICK = 1000;

/**
 * Whether two values are the same all the way down. `undefined` when nobody can say: one
 * object on both sides may have changed in place, and others have parts that can't be seen
 * from outside, such as a private field. Strict where it can matter after a reload: the
 * order of keys, and whether one object is in two places.
 */
function isSame(
  a: unknown,
  b: unknown,
  most = Infinity,
  seen = new Map<unknown, unknown>(),
): boolean | undefined {
  const isObject = typeof a === "object" && a !== null;
  if (!isObject || typeof b !== "object" || b === null) return Object.is(a, b);
  if (a === b) {
    // The content of a file never changes.
    return (typeof Blob !== "undefined" && a instanceof Blob) || undefined;
  }
  const partner = seen.get(a);
  if (partner || seen.has(b)) return partner === b;
  if (seen.size > most) return undefined;
  seen.set(a, b);
  seen.set(b, a);
  const kind = Object.getPrototypeOf(a) ?? Object.prototype;
  if (kind !== (Object.getPrototypeOf(b) ?? Object.prototype)) return false;
  if (kind === Date.prototype) return Object.is(+a, +b);
  if (kind === Map.prototype || kind === Set.prototype) {
    const [mine, others] = [a, b] as Set<unknown>[];
    return isSame([...mine!], [...others!], most, seen);
  }
  const isList = kind === Array.prototype;
  if (
    (!isList && kind !== Object.prototype) ||
    "toJSON" in b ||
    Object.getOwnPropertySymbols(b).length > 0
  ) {
    return undefined;
  }
  const [mine, others] = [a, b] as Record<PropertyKey, unknown>[];
  // To list the numbers of a long list takes longer than to compare it. A quick look can
  // do without: it only misses the names that a list can have, too.
  const keysOf = (value: object) =>
    isList && most < Infinity ? (value as string[]) : Object.keys(value);
  const keys = keysOf(a);
  const otherKeys = keysOf(b);
  if (keys.length !== otherKeys.length) return false;
  if (isList && mine!.length !== others!.length) return false;
  const isDense = isList && keys.length === mine!.length;
  let result: boolean | undefined = true;
  for (let i = 0; i < keys.length; i++) {
    const key = isDense ? i : keys[i]!;
    if (!isDense && key !== otherKeys[i]) return false;
    const isPartSame = isSame(mine![key], others![key], most, seen);
    if (isPartSame === false) return false;
    result &&= isPartSame;
  }
  return result;
}

function joinInspectHub(store: InspectedStore): Inspection {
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
  api: PersistApi<any, any>,
  rest?: Pick<InspectedStore, "getStorage" | "isOutdated" | "save">,
): Inspection | undefined {
  try {
    if (
      process.env.NODE_ENV === "development" &&
      typeof document !== "undefined"
    ) {
      return joinInspectHub({
        source,
        api,
        initial: copyPlain(source.getState()),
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

function createNoopApi<TState, TPersistedState>(
  options: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  return {
    setOptions() {},
    flush: () => Promise.resolve(false),
    getSaveStatus: () => "failed",
    onSaveStatus: () => () => {},
    clearStorage() {},
    rehydrate() {},
    hasHydrated: () => true,
    onHydrate: () => () => {},
    onFinishHydration: () => () => {},
    getOptions: () => options,
    destroy() {},
  };
}

function resolveDefaultStorage<TState, TPersistedState>(
  options: PersistOptions<TState, TPersistedState>,
): PersistStorage<TPersistedState> | undefined {
  if (options.storage) return options.storage;
  // No `typeof` guard: it throws too where the browser blocks site data.
  // `createStorage` reads the global in its own try and returns `undefined`.
  // JSON default keeps the core zero-dep — a seroval default would drag a
  // runtime dependency into every consumer. `Set`/`Map`/`Date` users opt in
  // by passing `createSerovalStorage` from `./codecs/seroval` explicitly.
  return createJSONStorage<TPersistedState>(() => localStorage);
}

/**
 * A tab can hear of one entry a moment before it sees another one that was saved at the
 * same time. So where a load has found nothing, look twice before the start state goes
 * there, in ms.
 */
const SECOND_LOOK = 100;

/**
 * The state at the last moment when the store and the storage agreed: something was saved
 * or loaded, or the load found nothing to use. While the state is still this one, there
 * is nothing new to write.
 */
interface Agreed {
  /** The `timestamp` of the entry. What another tab saves later has a higher one. */
  at: number;
  /** Whether `skipPersist` wanted no entry. */
  isSkipped: boolean;
  /**
   * Whether nothing of it is missing in the storage: it was loaded from there, or written
   * alone, or it is only the start of the store.
   */
  isSure: boolean;
  /** Whether that is proven, and a look needs no comparison any more. */
  isSeen: boolean;
  /** Whether the load has found nothing, and nobody has looked again since. */
  isStart?: boolean;
  /** The state as it was handed over. Parts of it may have changed in place since. */
  state: unknown;
  /** What the codec has made of the entry: a text, or else a copy that nobody else has. */
  made: unknown;
  /** How it was made. Unknown for a storage that isn't from `createStorage`. */
  encode?: Encode;
  /** A write of this state, or a look for it, that is on its way. It never rejects. */
  busy?: Promise<boolean>;
}

/** What a write ends in. `unchanged`: the storage has the state, and nothing was written. */
type WriteResult = boolean | "unchanged";

/**
 * Attach persist to any `PersistableSource`: hydrate from storage on create,
 * write when a `setState` has changed what is saved. Returns the lifecycle `PersistApi`.
 * No-op `PersistApi` (always hydrated) when storage is unavailable (SSR / tests).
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

  let storage = resolveDefaultStorage(options);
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
      options.onError(error, { name: options.name, phase });
    } else if (process.env.NODE_ENV !== "production") {
      console.error(
        `[persistStore] ${phase} error for '${options.name}':`,
        error,
      );
    }
  };

  if (!storage) {
    const message = `[persistStore] Unable to persist '${options.name}' — storage unavailable.`;
    if (options.onError) {
      options.onError(new Error(message), {
        name: options.name,
        phase: "hydrate",
      });
    } else if (process.env.NODE_ENV !== "production") {
      console.warn(message);
    }
    const noopApi = createNoopApi(options);
    inspection = inspect(source, noopApi);
    return { ...noopApi, destroy: () => inspection?.leave() };
  }

  let hasHydratedFlag = false;
  let isLoading = false;
  /** Those who wait for the end of loading. */
  const loadWaiters = new Set<() => void>();
  const endLoading = () => {
    isLoading = false;
    for (const done of loadWaiters) done();
    loadWaiters.clear();
  };
  let hydrationVersion = 0;
  /** Goes up when `setOptions` changes the place or the version: a new start. */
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
  // The same for a look at the storage that a load has interrupted, unless the load has
  // found something: then it is answered.
  let lookAfterLoad = false;
  const hydrationListeners = new Set<PersistListener<TState>>();
  const finishHydrationListeners = new Set<PersistListener<TState>>();

  /** `undefined` when nobody can say what the storage has: then every change is written. */
  let agreed: Agreed | undefined;
  /** The writes on their way. Two at once can end in any order. */
  let running = 0;
  /** The write generation that waits for an answer, and may still have to write. */
  let waiting: number | undefined;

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

  // Envelope built fresh per attempt (retry included): always stamp
  // `timestamp` (cheap, backward compatible) so `maxAge` expiry has a basis;
  // `buster` only when configured — both read at attempt time.
  const buildEnvelope = (
    state: TPersistedState,
    timestamp = Date.now(),
  ): StorageValue<TPersistedState> => ({
    state,
    version: options.version,
    timestamp,
    ...(options.buster !== undefined ? { buster: options.buster } : {}),
  });

  const toPlain = (state: TPersistedState) =>
    source.toPlain ? source.toPlain(state) : state;

  const track = <T>(result: T): T => {
    if (result instanceof Promise) {
      running++;
      const end = () => void running--;
      result.then(end, end);
    }
    return result;
  };

  const attemptWrite = (envelope: StorageValue<TPersistedState>) =>
    track(storage!.setItem(options.name, envelope));

  const wantsNoEntry = (state: TPersistedState) =>
    Boolean(options.skipPersist?.(state));

  /**
   * Whether writing this state would change nothing but the time. What counts is what the
   * codec makes of it, as a reload gets nothing else. If that isn't a text, all of it has
   * to be the same as in the copy.
   */
  const isAgreed = (
    { at, encode, made, state }: Agreed,
    getPlain = () => toPlain(getPersistedSlice()),
  ): boolean => {
    try {
      const envelope = buildEnvelope(getPlain(), at);
      // If there is a change, this often finds it at once.
      if (isSame(state, envelope.state, QUICK) === false) return false;
      return isSame(made, encode ? encode(envelope) : envelope) === true;
    } catch {
      return false;
    }
  };

  /** For a state that is still the agreed one: whether the storage needs it all the same. */
  const isOwed = (known: Agreed, entry: SavedStamp | null | undefined) => {
    if (!entry) return !known.isSkipped; // Somebody has deleted it.
    const at = entry.timestamp ?? 0;
    if (at > known.at) {
      // Another tab has saved something newer. There is no news here to replace it.
      known.isSure = true;
      return false;
    }
    if (at < known.at) return true;
    if (known.isSkipped || known.isSeen) return !known.isSure;
    const raw = known.encode && writtenAs.get(entry)?.raw;
    // Needed for two writes at once, which can end in any order, and for IndexedDB. That
    // copies the state a moment after it got it, and it may have changed in place meanwhile.
    const isThere = raw ? isSame(known.made, raw) : undefined;
    if (isThere === undefined) return !known.isSure;
    known.isSeen = known.isSure = isThere;
    return !isThere;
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
        await attemptWrite(buildEnvelope(toPlain(current)));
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
    getPlain: () => TPersistedState,
    generation: number,
    canRetry: boolean,
  ): boolean | Promise<boolean> => {
    const isAlone = running === 0;
    try {
      const envelope = buildEnvelope(getPlain());
      const result = attemptWrite(envelope);
      const mine = agreeOnWrite(() => envelope);
      return follow(mine, isAlone, result, (error) => {
        if (!options.retryWrite || !canRetry) throw error; // → writeSafe's containment
        return retryLoop(state, error, generation);
      });
    } catch (error) {
      if (!options.retryWrite || !canRetry) throw error; // → writeSafe's containment
      return retryLoop(state, error, generation);
    }
  };

  /** What the storage has after this write. In doubt, nothing is known of it. */
  const agreeOnWrite = (
    getEnvelope: () => StorageValue<TPersistedState>,
    isSkipped = false,
  ): Agreed | undefined => {
    try {
      const envelope = getEnvelope();
      const { encode, raw = envelope } = writtenAs.get(envelope) ?? {};
      return {
        at: envelope.timestamp!,
        encode,
        isSeen: typeof raw === "string",
        isSkipped,
        isSure: true,
        made: copyPlain(raw),
        state: envelope.state,
      };
    } catch {
      return undefined; // Too deep to copy, for example.
    }
  };

  /** Agrees on what is being written, once it is there. What failed was never agreed on. */
  const follow = (
    mine: Agreed | undefined,
    isAlone: boolean,
    result: void | Promise<void>,
    onError: (error: unknown) => boolean | Promise<boolean>,
  ): boolean | Promise<boolean> => {
    agreed = mine;
    if (!(result instanceof Promise)) return true;
    const end = (isThere: boolean): boolean => {
      if (mine) {
        mine.busy = undefined;
        mine.isSure = isThere && isAlone;
        mine.isSeen &&= isAlone;
      }
      if (!isThere && agreed === mine) agreed = undefined;
      return isThere;
    };
    if (mine) {
      mine.isSure = false;
      mine.busy = result.then(
        () => end(true),
        () => end(false),
      );
    }
    return result.then(() => true, onError);
  };

  /**
   * The state is still the agreed one. So look whether the storage has it: the app may
   * have deleted it, or another tab may have saved. A look that takes its time holds up
   * nothing, since a real change doesn't come here.
   */
  const checkAgreed = (
    known: Agreed,
    generation: number,
    isTeardown: boolean,
  ): WriteResult | Promise<WriteResult> => {
    const write = () => {
      agreed = undefined;
      const result = writeToStorage(isTeardown);
      if (result instanceof Promise) setSaveStatus("saving");
      return result;
    };
    // The storage doesn't say what it has now, or not in time. The start of a store isn't
    // worth the risk that something is there.
    const giveUp = () => (known.isSure ? "unchanged" : write());
    const start = era;
    /** Only the latest one goes on, and only for the same place. */
    const isStillOn = () => {
      if (generation !== writeGeneration || start !== era) return false;
      waiting = undefined;
      return true;
    };
    const waitFor = (busy: Promise<boolean>) => {
      waiting = generation;
      return busy.then((isThere) =>
        isStillOn() ? writeToStorage() : isThere && "unchanged",
      );
    };
    const judge = (entry: SavedStamp | null | undefined) => {
      if (!isOwed(known, entry)) return "unchanged";
      if (entry || !known.isStart || isTeardown) return write();
      known.isStart = false;
      known.busy = new Promise((resolve) => {
        setTimeout(() => {
          known.busy = undefined;
          resolve(true);
        }, SECOND_LOOK);
      });
      return waitFor(known.busy);
    };
    if (known.busy && !isTeardown) return waitFor(known.busy);
    let entry;
    try {
      entry = peek();
    } catch {
      return giveUp();
    }
    if (!(entry instanceof Promise)) return judge(entry);
    if (isTeardown) {
      entry.catch(() => {});
      return giveUp();
    }
    waiting = generation;
    const free = () => {
      known.busy = undefined;
      return true;
    };
    known.busy = entry.then(free, free);
    return entry.then(
      (stamp) => (isStillOn() ? judge(stamp) : "unchanged"),
      () => (isStillOn() ? giveUp() : "unchanged"),
    );
  };

  const writeToStorage = (
    isTeardown = false,
  ): WriteResult | Promise<WriteResult> => {
    const state = getPersistedSlice();
    const generation = ++writeGeneration;
    const isSkipped = wantsNoEntry(state);
    let plain: { state: TPersistedState } | undefined;
    const getPlain = () => (plain ??= { state: toPlain(state) }).state;
    if (agreed?.isSkipped === isSkipped && isAgreed(agreed, getPlain))
      return checkAgreed(agreed, generation, isTeardown);
    agreed = undefined;
    // skipPersist semantics are on the option JSDoc (evaluated against the
    // partialized slice). The removal is never retried (`retryWrite` covers
    // setItem only), but it DOES start a new generation above — a stale retry
    // loop must not resurrect a key the removal just deleted.
    if (isSkipped) {
      const isAlone = running === 0;
      const removal = track(storage!.removeItem(options.name));
      const mine = agreeOnWrite(() => buildEnvelope(getPlain()), true);
      return follow(mine, isAlone, removal, (error) => {
        throw error;
      });
    }
    return writeGuarded(state, getPlain, generation, !isTeardown);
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
    isTeardown = false,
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
      const result = writeToStorage(isTeardown);
      if (!(result instanceof Promise)) return end(result);
      writeOnItsWay = result.then(end, fail);
      // Looking whether it is still there isn't saving.
      if (waiting !== writeGeneration) setSaveStatus("saving");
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
  // the loop silently, and the error would never reach `onError`. The same goes for a
  // look that may still find out that something has to be written.
  const writePendingAtTeardown = () => {
    if (throttleTimer === undefined && waiting !== writeGeneration) return;
    cancelPendingWrite();
    writeSafe(true);
  };

  // Subscribe-write entry point: immediate without `throttleMs`; otherwise
  // trailing throttle — EXCEPT skipPersist removals, which stay immediate (a
  // reset-to-default must drop the key now) and cancel any pending write (the
  // removal supersedes the older state it would have flushed).
  const scheduleWrite = () => {
    if (options.throttleMs === undefined || isOutdated) {
      writeSafe();
      return;
    }
    if (options.skipPersist?.(getPersistedSlice())) {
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
    if (!hasHydratedFlag) {
      // A user setState during an async hydrate — the gate drops it (a stale
      // flush would race the storage read); re-scheduled after settle. Skip the
      // persist-core-driven merge (`internalSetState`) — not a user write to recover.
      if (internalSetState) return;
      writeAfterLoad = true;
      if (isLoading && !isOutdated) setSaveStatus("saving");
      return;
    }
    scheduleWrite();
  });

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
          try {
            options.onCrossTabRemove();
          } catch (error) {
            reportError(error, "crossTab");
          }
          return;
        }
        void api.rehydrate();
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

  const isOtherVersion = ({ version }: StorageValue<TPersistedState>) =>
    typeof version === "number" && version !== options.version;

  // Resolve a non-expired stored payload into the state to merge, running
  // `migrate` when versions differ. `state: undefined` = nothing usable
  // (version mismatch without a migrate fn — reported, not thrown).
  const resolveStoredState = async (
    stored: StorageValue<TPersistedState>,
  ): Promise<{ state: TPersistedState | undefined; migrated: boolean }> => {
    if (isOtherVersion(stored)) {
      if (options.migrate) {
        return {
          state: await options.migrate(stored.state, stored.version!),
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

  // Hydration-start prologue: notify start listeners and capture the optional
  // post-rehydration callback from `onRehydrateStorage`. Either may throw —
  // the caller's catch owns containment.
  const beginHydration = ():
    | ((state?: TState, error?: unknown) => void)
    | undefined => {
    for (const cb of hydrationListeners) cb(source.getState());
    return options.onRehydrateStorage?.(source.getState()) || undefined;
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

  // Merge step: land the resolved state into the source via the configured
  // merge (default shallow spread). `undefined` = nothing usable — the source
  // keeps its current/initial state.
  const applyResolvedState = (migratedState: TPersistedState | undefined) => {
    if (migratedState === undefined) return;
    const merge = options.merge ?? shallowSpreadMerge;
    // Mark this as persist-core's own setState so the subscribe gate doesn't
    // record it as a user write to re-schedule (the merge is not a write event).
    internalSetState = true;
    try {
      source.setState(() => merge(migratedState, source.getState()));
    } finally {
      internalSetState = false;
    }
  };

  /** What a load has found. A copy, since `merge` may change it in place. */
  const keepLoaded = (stored: StorageValue<TPersistedState>) => {
    const { encode, raw = stored } = writtenAs.get(stored) ?? {};
    try {
      return {
        at: stored.timestamp ?? 0,
        encode,
        made: copyPlain(raw),
        stored,
      };
    } catch {
      return undefined; // Too deep to copy, for example.
    }
  };

  /** Agrees on the state after a load, unless it has something that is still to save. */
  const agreeOnLoad = (
    at: number,
    hasNews: () => boolean,
    loaded?: ReturnType<typeof keepLoaded>,
  ) => {
    try {
      const state = getPersistedSlice();
      const isSkipped = wantsNoEntry(state);
      const encode = loaded?.encode;
      // Only a quick look. If it missed something, or if the entry has no time or version,
      // the next change of anything finds a difference to what was loaded, and saves it.
      // So it does if `merge`, the codec or a schema has made something else of the entry.
      const isLoaded =
        loaded && isSame(loaded.stored.state, state, QUICK) !== false;
      let made = loaded?.made;
      let isSure = isLoaded || !loaded;
      if (!isLoaded) {
        const envelope = buildEnvelope(toPlain(state), at);
        made = copyPlain(encode ? encode(envelope) : envelope);
        isSure ||= isSame(made, loaded!.made) === true;
      }
      if (isSkipped && loaded) isSure = false;
      if (isLoaded || !hasNews())
        agreed = {
          at,
          encode,
          isSeen: isSure,
          isSkipped,
          isStart: !loaded,
          isSure,
          made,
          state,
        };
    } catch {
      // A function of the app that didn't expect to be asked now.
    }
  };

  // Shared finish/fail epilogue: settle the post-rehydration callback, flip
  // the flag, notify finish-hydration listeners. Failed hydrate still ends
  // hydration — flip the flag or subscribe-writes stay gated forever.
  // The flag flips BEFORE the callbacks run so a throwing user callback
  // can't double-settle: the caller checks `hasHydratedFlag` and treats a
  // post-settle throw as report-only (listeners never run twice).
  const settleHydration = (
    postRehydrationCallback:
      | ((state?: TState, error?: unknown) => void)
      | undefined,
    failure?: { error: unknown },
  ) => {
    hasHydratedFlag = true;
    endLoading();
    if (lookAgain) lookForNewer();
    if (failure) {
      postRehydrationCallback?.(undefined, failure.error);
    } else {
      postRehydrationCallback?.(source.getState(), undefined);
    }
    for (const cb of finishHydrationListeners) cb(source.getState());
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
    if (stored || !storage?.peek) return;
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

  const hydrate = async (): Promise<void> => {
    if (!storage) return;

    const currentVersion = ++hydrationVersion;
    hasHydratedFlag = isWritingBack = false;
    if (!isLoading) writeAfterLoad = lookAfterLoad = false;
    isLoading = true;
    if (waiting === writeGeneration) lookAfterLoad = true;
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

    // Assigned inside the try: a throwing `onHydrate` listener or
    // `onRehydrateStorage` factory must land in the catch below (reported +
    // hydration ended), not escape as an unhandled rejection from the
    // fire-and-forget `void hydrate()` / crossTab `void api.rehydrate()` calls.
    let postRehydrationCallback:
      | ((state?: TState, error?: unknown) => void)
      | undefined;
    // Distinguish a throwing user `migrate()` (phase "migrate") from storage
    // read failures (phase "hydrate") in the shared catch.
    let errorPhase: "hydrate" | "migrate" = "hydrate";
    const start = era;
    /** From this moment on, another tab may save what this load doesn't find. */
    const since = Date.now();
    let isAlone = true;
    /**
     * Whether the state before the merge had something that was never saved. Some stores tell
     * a change a moment later, so it doesn't matter whether one was heard of.
     */
    const askForNews = () => {
      const known = agreed;
      try {
        const state = getPersistedSlice();
        return () => !known || !isAgreed(known, () => toPlain(state));
      } catch {
        return () => true;
      }
    };

    try {
      postRehydrationCallback = beginHydration();

      const { name } = options;
      // A save that ends meanwhile doesn't count: this may read what was there before it.
      const isReload = hasLoaded;
      lookAgain = isAskingStart;
      // A tab that has loaded before looks first: `maxAge`, `buster` and the clean-up of
      // a codec would delete the newer data.
      let first = isReload ? peekSafely() : null;
      // No `await` for localStorage, so that a load takes no longer than before.
      if (first instanceof Promise) first = await first;
      if (currentVersion !== hydrationVersion) return;
      if (isReload && start === era && isNewer(first)) {
        becomeOutdated();
        settleHydration(postRehydrationCallback);
        return;
      }
      isAlone = running === 0;
      const stored = await storage!.getItem(name);
      if (currentVersion !== hydrationVersion) return;
      if (isReload && start === era && isNewer(stored)) {
        becomeOutdated();
        settleHydration(postRehydrationCallback);
        return;
      }
      if (!isReload && start === era) rememberStart(stored);

      const { expired, live } = partitionExpired(stored);
      if (expired) {
        await storage!.removeItem(options.name);
        if (currentVersion !== hydrationVersion) return;
      }

      errorPhase = "migrate";
      const resolved = live
        ? await resolveStoredState(live)
        : { state: undefined, migrated: false };
      errorPhase = "hydrate";

      if (currentVersion !== hydrationVersion) return;

      // `migrate` may take its time, and its result is written back.
      if (resolved.migrated && lookAgain) {
        lookAgain = false;
        const stamp = await peekSafely();
        if (currentVersion !== hydrationVersion) return;
        if (start === era && isNewer(stamp)) {
          becomeOutdated();
          settleHydration(postRehydrationCallback);
          return;
        }
      }

      const hasNews = askForNews();
      const isLoaded = !resolved.migrated && resolved.state !== undefined;
      const loaded = isLoaded ? keepLoaded(live!) : undefined;
      applyResolvedState(resolved.state);

      agreed = undefined;
      if (!resolved.migrated && isAlone && start === era) {
        // Data of another version stays until something changes.
        const at = live && isOtherVersion(live) ? -Infinity : since - 1;
        if (loaded) agreeOnLoad(loaded.at, hasNews, loaded);
        else if (!isLoaded) agreeOnLoad(at, hasNews);
      }
      if (loaded && agreed) lookAfterLoad = false;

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
      settleHydration(postRehydrationCallback);
      // Re-schedule the write this hydrate cancelled on entry, OR a user
      // setState that the subscribe gate dropped during the async window: the
      // state it captured is still the current state (post-merge), and dropping
      // it would leave storage stale until the next setState.
      if (writeAfterLoad || lookAfterLoad) scheduleWrite();
    } catch (error: unknown) {
      if (currentVersion !== hydrationVersion) return;
      reportError(error, errorPhase);
      // A throw AFTER settleHydration (a throwing finish listener or
      // post-rehydration callback) is report-only: `hasHydratedFlag` is this
      // invocation's settled-sentinel (the version guard above excludes a
      // newer hydrate's flag reset), and settling again would re-run every
      // listener and let a second throw escape the fire-and-forget callers.
      if (hasHydratedFlag) return;
      // What couldn't be loaded stays until something changes.
      const isNews = askForNews()() || !isAlone || start !== era;
      agreed = undefined;
      if (!isNews) agreeOnLoad(-Infinity, () => false);
      try {
        settleHydration(postRehydrationCallback, { error });
      } catch (settleError) {
        reportError(settleError, "hydrate");
      } finally {
        if (writeAfterLoad || lookAfterLoad) scheduleWrite();
      }
    }
  };

  // Register the clear callback only when a `registry` is wired. The closure
  // reads `api` (declared just below) only when invoked during
  // `registry.clearAll()` — long after `api` is bound — so the forward
  // reference is safe.
  const unregisterClear = options.registry?.register(() => api.clearStorage());

  const api: PersistApi<TState, TPersistedState> = {
    setOptions(newOptions) {
      // Skip explicit `undefined` entries so `{ merge: undefined }` can't
      // clobber the default — only real values win.
      const next = newOptions.storage;
      const start = era;
      const isOther = (key: "name" | "version") =>
        newOptions[key] !== undefined && newOptions[key] !== options[key];
      // A wrapper around the same place, as the devtools use it, is no other one.
      const isOtherPlace =
        next !== undefined && (next.raw ?? next) !== (storage?.raw ?? storage);
      if (isOther("name") || isOther("version") || isOtherPlace) {
        hasLoaded = isOutdated = isAskingStart = false;
        accepted = latestQuestion = undefined;
        era++;
      }
      if (start !== era || next) agreed = undefined;
      options = mergeDefined(options, newOptions);
      if (newOptions.storage) {
        storage = newOptions.storage;
      }
    },
    async flush() {
      while (true) {
        if (isLoading) {
          await new Promise<void>((resolve) => loadWaiters.add(resolve));
          continue;
        }
        if (throttleTimer !== undefined) {
          cancelPendingWrite();
          writeSafe();
        }
        if (!writeOnItsWay) return hasHydratedFlag && saveStatus === "saved";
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
      cancelPendingWrite();
      writeGeneration++;
      latestWrite = undefined;
      writeOnItsWay = undefined;
      setSaveStatus("saved");
      const removal = track(storage?.removeItem(options.name));
      // It is gone, so the next change of anything saves it, also without a look.
      if (agreed) agreed.isSure = false;
      if (!inspection) return removal;
      const { tell } = inspection;
      if (removal instanceof Promise)
        return removal.then(() => tell("cleared"));
      tell("cleared");
      return removal;
    },
    rehydrate: hydrate,
    hasHydrated: () => hasHydratedFlag,
    onHydrate(fn) {
      hydrationListeners.add(fn);
      return () => hydrationListeners.delete(fn);
    },
    onFinishHydration(fn) {
      finishHydrationListeners.add(fn);
      return () => finishHydrationListeners.delete(fn);
    },
    getOptions: () => options,
    destroy() {
      inspection?.leave();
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
      endLoading();
      // Supersede any in-flight retryWrite loop — it abandons silently at its
      // next generation check instead of writing after teardown.
      writeGeneration++;
    },
  };

  inspection = inspect(source, api, {
    getStorage: () => storage,
    isOutdated: () => isOutdated,
    save() {
      agreed = undefined;
      if (hasHydratedFlag) writeSafe();
    },
  });

  // Nobody has changed anything yet, so there is nothing to save.
  agreeOnLoad(0, () => false);
  // After the devtools know the store, so that they hear of the first load too.
  if (!options.skipHydration) {
    void hydrate();
  }

  return api;
}
