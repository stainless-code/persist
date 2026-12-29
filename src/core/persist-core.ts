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
  getItem: (
    name: string,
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
   * slice as it was writes nothing. Its content decides: the same object with something
   * else inside is a change, and a new object with the same inside is none.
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
   * data, and the save status is `failed`. Ask people to reload the page. Another
   * `name` or {@link storage} doesn't change that, only another `version` does.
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
   * awaited) so no coalesced state is silently dropped.
   * @default undefined (no throttling — every change is written at once)
   */
  throttleMs?: number;
  /**
   * Shrink-or-give-up write retry. When a `setItem` throws (sync quota) or
   * rejects (async backend), the callback receives the slice that failed,
   * the error, and `errorCount` (1 on the first invocation, incrementing per
   * retry). Return a smaller state to re-attempt — the storage envelope is
   * rebuilt fresh per attempt (new `timestamp`, the `version` and `buster` that the save
   * began with)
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

/**
 * For `reset` of {@link PersistApi.switchTo}: it may return anything but a promise, as the
 * store has to be empty by then.
 */
export type NoPromise<R> =
  R extends PromiseLike<unknown>
    ? "`reset` must not return a promise: empty the store at once"
    : R;

/** Lifecycle handle returned by `persistSource` / `persistStore` / `persistAtom`. */
export interface PersistApi<TState, TPersistedState = TState> {
  /**
   * Merge new options (explicit `undefined` entries are ignored). Structural
   * options wired at create time — `registry`, `crossTab`,
   * `crossTabEventTarget` — are NOT re-wired here: passing them after creation
   * updates `getOptions()` but attaches no listener / registration.
   *
   * Another `name` or `storage` is another place, and keeps the state. Call `rehydrate()`
   * after it. What still waits is saved in the old place, and a load or a save that is on
   * its way ends there. So never empty the store before you change the name: that is a
   * change, and it would be saved there. For another user, use {@link switchTo}.
   *
   * In the same place, the new options count at once: for a load that is under way, and
   * for a change that waits. A save that has its state already keeps its `version` and
   * `buster`, also when `retryWrite` tries it again.
   */
  setOptions: (
    options: Partial<PersistOptions<TState, TPersistedState>>,
  ) => void;
  /**
   * For the next user: save what still waits under the name of now, empty the store with
   * `reset`, and load what is saved under `name`. `hasHydrated()` is `false` from the call
   * on, and nothing that changes from then on is saved under the old name. A save there
   * that isn't through goes on by itself, so a slow storage holds up nobody.
   *
   * `reset` has to put the empty state into your store, all at once: it must not return a
   * promise, and what it does after that still reaches the store. It runs a moment after the call, when `name` is set already, and isn't saved.
   * So wait for the promise before you change the store. If `reset` throws, `onError`
   * hears about it (phase `"hydrate"`) and the promise rejects. Then nothing is loaded or
   * saved until a later switch succeeds.
   *
   * Resolves when the state is there. If calls overlap, the last one wins, and all of them
   * end with it. If `destroy()` comes before that, it rejects: the state isn't there. To
   * keep the state, use {@link setOptions}.
   *
   * Switch each store by itself, and each part of a store that you save by itself: in one
   * go, or one after the other. Let `reset` empty its own part only. If it empties another
   * one too, that isn't saved, and is loaded again. Until then, `hasHydrated()` is `false`
   * there. A part that isn't switched yet still belongs to the last user.
   *
   * After `clearStorage()` or `clearAll()`, nothing of the last user is saved again, unless
   * something changes after it. Call no other method in `reset`. `clearStorage()` there
   * removes the entry of the last user.
   *
   * @example
   * ```ts
   * await saved.switchTo(`cart:${userId}`, () => {
   *   store.setState(() => ({ items: [] }));
   * });
   * ```
   */
  switchTo: <R>(name: string, reset: () => NoPromise<R>) => Promise<void>;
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
   * {@link PersistOptions.retryWrite} loop. After {@link switchTo}, what the last user typed
   * before the first load was over is still saved. Required for non-singleton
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
   * can't save those. And if it changes lists in place, return a copy: a save that is
   * tried again later must not contain what was added for another `name`.
   */
  toPlain?: <T>(slice: T) => T;
  /**
   * The store that this reads. When you save two parts of one store, both need the same
   * one here, so that the load of one part isn't taken for a change of the other.
   * @default this source itself
   */
  store?: object;
}

/** @internal */
export interface ReadableSource<TState> extends PersistableSource<TState> {
  /**
   * Reads the state in a call, so that an effect around the call doesn't notice. Valtio and
   * Pinia tell a change a moment later, and without this, nobody would know of it yet.
   */
  readNow: <T>(read: () => T) => T;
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
   * What changes until the promise resolves is removed too, as long as the
   * store keeps its name. After that, only a change of what is saved brings an
   * entry back, and not one of something else. At a logout, also call
   * {@link PersistApi.switchTo}, since the state is still in memory.
   */
  clearAll: () => Promise<void>;
}

/** Above zero while `clearAll` runs, and until whoever waited for it had a turn. */
let openClears = 0;
const endClear = async (): Promise<void> => {
  for (let i = 0; i < 10; i++) await Promise.resolve();
  openClears--;
};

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
      openClears++;
      const results = await Promise.allSettled(
        // At once, as each clears the name of now. The app may go on to the next one.
        [...clears].map(async (clear) => clear()),
      );
      void endClear();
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
  ): StorageValue<S> | null => {
    if (raw === null) return null;
    try {
      return noteText(codec.decode(raw), raw);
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

  const made: PersistStorage<S> = {
    getItem(name) {
      const raw = storage.getItem(name) ?? null;
      if (raw instanceof Promise) {
        return raw.then((value) => parseStored(name, value ?? null));
      }
      return parseStored(name, raw);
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

/** A wrapper around a storage, as the devtools use it, has the same `raw`. */
const isSameStorage = (
  a: PersistStorage<any>,
  b: PersistStorage<any>,
): boolean => (a.raw ?? a) === (b.raw ?? b);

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
  /** Without a name, it is about the one of now. */
  tell: (what: string, error?: unknown, name?: string) => void;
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
 * two places. An object of a class may have hidden parts, so it comes with `UNSURE`.
 * How many parts come next is always in it, so one list is never the start of another.
 */
const UNSURE = Symbol();
const isSure = (form: Form | undefined) =>
  !(Array.isArray(form) && form.includes(UNSURE));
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
      if (typeof Blob === "undefined" || !(part instanceof Blob)) add(UNSURE);
      return add(part);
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
    tell(what, error, about) {
      const { name: now } = store.api.getOptions();
      const name = about ?? now;
      const last = hub.log.at(-1);
      if (last && last.name === name && last.what === what && !error) {
        last.times++;
        last.at = Date.now();
      } else {
        hub.log.push({ at: Date.now(), name, what, error, times: 1 });
        if (hub.log.length > INSPECT_LOG_LENGTH) hub.log.shift();
      }
      if (name === now) store.problem = error ? hub.log.at(-1) : undefined;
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

/** For a callback of the app that throws where nobody can catch it. */
const throwLater = (error: unknown): void => {
  void Promise.reject(error);
};

/** Of `switchTo`. A gap would show one user under the name of another. */
const runReset = (reset: () => unknown): void => {
  const result = reset() as PromiseLike<unknown> | undefined;
  if (typeof result?.then !== "function") return;
  result.then(undefined, () => {});
  throw new TypeError(
    "[persistStore] `reset` returned a promise. It has to be done when it returns.",
  );
};

/** @internal */
export const destroyedError = () =>
  new Error(
    "[persistStore] `switchTo` was called after `destroy`, or `destroy` came in between. The state of the next user isn't there.",
  );

/**
 * Above zero while Persist empties or loads a store, and a moment longer. What another
 * store changes in answer to that isn't a change by the user.
 */
let ownChanges = 0;

/** A `reset`, or a load of a switch. Or somebody is back whom a `reset` had emptied. */
interface Move {
  by: Neighbour;
  kind: "reset" | "load" | "return";
  store: object;
}
/**
 * One instance, as the switch of another sees it. It saves what waits, before stores are
 * changed. What it returns has to be called after that, and tells whether `move` has to give
 * way. See docs/architecture.md.
 */
type Neighbour = (move: Move) => (() => boolean | void) | undefined;
const neighbours = new Set<{ deref: () => Neighbour | undefined }>();
/** Those that have switched already, until one of them switches again. */
let round = new WeakSet<Neighbour>();
/** The calls of `switchTo` that are under way. */
let switches = 0;
/** What changes stores right now, and a moment longer. */
const moves = new Set<Move>();
const isMovedBy = (mine: Neighbour, kind?: Move["kind"]): boolean => {
  for (const move of moves)
    if (move.by !== mine && (!kind || move.kind === kind)) return true;
  return false;
};
/** They load again what a `reset` has emptied. The first ones now, the others after all. */
const returning = new Set<Promise<void>>();
const waitingToReturn = new Set<() => Promise<void>>();

/** Until each store has told its change, also one that follows another one. */
const moment = async (): Promise<void> => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

/** Returns whether it has to give way. */
const makeMove = (move: Move, change: () => void): boolean => {
  const ends: ReturnType<Neighbour>[] = [];
  for (const ref of neighbours) {
    const other = ref.deref();
    if (!other) neighbours.delete(ref);
    else if (other !== move.by) ends.push(other(move));
  }
  moves.add(move);
  try {
    change();
  } finally {
    void moment().then(() => moves.delete(move));
  }
  // Each of them has to look.
  return ends.filter((end) => end?.()).length > 0;
};

const returnLater = (): void => {
  // The app may call `switchTo` for the next one right after this.
  setTimeout(() => {
    if (switches > 0) return;
    const all = [...waitingToReturn];
    waitingToReturn.clear();
    for (const comeBack of all) void comeBack();
  }, 0);
};

function createNoopApi<TState, TPersistedState>(
  source: PersistableSource<TState>,
  options: PersistOptions<TState, TPersistedState>,
): PersistApi<TState, TPersistedState> {
  let isDestroyed = false;
  let isHydrated = true;
  let switchCount = 0;
  const starts = new Set<PersistListener<TState>>();
  const ends = new Set<PersistListener<TState>>();
  const tell = (listeners: typeof starts) => {
    for (const listener of listeners) listener(source.getState());
  };
  return {
    setOptions() {},
    async switchTo(name, reset) {
      if (isDestroyed) throw destroyedError();
      const mine = ++switchCount;
      isHydrated = false;
      await Promise.resolve();
      if (isDestroyed) throw destroyedError();
      if (mine !== switchCount) return;
      options = { ...options, name };
      try {
        runReset(reset);
      } catch (error) {
        tell(starts);
        options.onError?.(error, { name, phase: "hydrate" });
        throw error;
      }
      tell(starts);
      isHydrated = true;
      tell(ends);
    },
    flush: () => Promise.resolve(false),
    getSaveStatus: () => "failed",
    onSaveStatus: () => () => {},
    clearStorage() {},
    rehydrate() {},
    hasHydrated: () => isHydrated,
    onHydrate(fn) {
      starts.add(fn);
      return () => starts.delete(fn);
    },
    onFinishHydration(fn) {
      ends.add(fn);
      return () => ends.delete(fn);
    },
    getOptions: () => options,
    destroy() {
      isDestroyed = true;
    },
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
  /** What it was made with. */
  of: PersistOptions<any, any>;
  /**
   * The storage doesn't have it: the write is on its way or has failed, or the place is
   * new. Until it has arrived, a change of anything writes again.
   */
  isUnsaved?: boolean;
  /** By `clearAll`, as at a logout. Only a change of this brings it back. */
  isGone?: boolean;
  /** `merge`, a codec or a schema has changed what was loaded, and that isn't saved yet. */
  isOwed?: boolean;
}

/** Older than any entry. */
const NOTHING: Pick<Known, "at" | "form"> = { at: 0, form: null };

/** With `maxAge`, a change of something else renews the time after this share of it. */
const RENEW_AFTER = 1 / 100;

/** The stores that are telling of a load right now. */
const loading = /* @__PURE__ */ new WeakSet<object>();

/** The store that a load is changing at this very moment. */
let merging: object | undefined;

/** What a write ends in. `unchanged`: there was nothing to write. */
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
    { name, onError } = options,
  ) => {
    inspection?.tell(phase, error, name);
    if (onError) {
      onError(error, { name, phase });
    } else if (process.env.NODE_ENV !== "production") {
      console.error(`[persistStore] ${phase} error for '${name}':`, error);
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
    const noopApi = createNoopApi(source, options);
    inspection = inspect(source, noopApi);
    return {
      ...noopApi,
      destroy() {
        noopApi.destroy();
        inspection?.leave();
      },
    };
  }

  let isDestroyed = false;
  let hasHydratedFlag = false;
  let isLoading = false;
  /** Those who wait for the end of loading. */
  const loadWaiters = new Set<() => void>();
  const loadEnd = () =>
    new Promise<void>((resolve) => loadWaiters.add(resolve));
  const endLoading = () => {
    isLoading = false;
    forgetPlaces();
    for (const done of loadWaiters) done();
    loadWaiters.clear();
  };
  let hydrationVersion = 0;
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
  /** One load is through, and a listener of its end has started another. */
  let isLoadedTwice = false;
  /** Since `clearStorage`, until something changes. Nothing older may be saved again. */
  let isCleared = false;
  /** By `clearAll`, as at a logout. */
  let isAllCleared = false;
  /** `clearAll` still runs for this place. What changes until its end goes, too. */
  let clearing: object | undefined;
  /** `clearAll` still runs elsewhere. A change goes with it if the next user comes at once. */
  let isFresh = false;
  /** To see whether something was saved since the clear. */
  let clearedCount = 0;
  /** Most stores don't have it. See `waiting`. */
  const { readNow } = source as Partial<ReadableSource<TState>>;
  /**
   * What the store has told, and what isn't saved yet. For a call that leaves this place or
   * saves it now: it must not read the store, since an effect of Vue, MobX or signals around
   * it would run again with each change. `typed` is all of the state, during a first load.
   */
  let waiting: { slice?: TPersistedState; typed?: TState } | undefined;
  /** Goes up with each change that the store tells. */
  let changeCount = 0;

  /** What a place held when this version of the app began with it. */
  interface Start {
    /** Whether it was read before: from then on, newer data is from another tab. */
    hasLoaded?: boolean;
    /** What was there. An app may start with newer data, and keep saving. */
    accepted?: SavedStamp;
    /** While nobody knows yet what was there. */
    isAsking?: boolean;
    /** The latest question about it. The answer to an older one doesn't count. */
    question?: object;
  }
  interface Save {
    /** Those of its beginning. */
    options: PersistOptions<TState, TPersistedState>;
    /** See `saveMemory`. */
    generation: number;
    leaves: number;
    /** What it writes, or `null` when it removes. */
    entry?: StorageValue<TPersistedState> | null;
    /** What it wrote first, before `retryWrite` made something else of it. */
    slice?: TPersistedState;
    /** `retryWrite` has it now, so a newer generation ends it. */
    isRetry?: boolean;
    promise?: Promise<WriteResult>;
  }
  /**
   * A name in a storage. A load or a save ends in the place where it began, also when the
   * app has gone to another one meanwhile.
   */
  interface Place {
    /** Those of now, or of when it was left. */
    options: PersistOptions<TState, TPersistedState>;
    storage: PersistStorage<TPersistedState>;
    start: Start;
    /** Whether the state in memory is all there is, as after a load. */
    isLoaded: boolean;
    /** `undefined` when nobody can say. Then the next change of anything is saved. */
    known?: Known;
    writeGeneration: number;
    /** The latest one, as long as it is on its way. */
    save?: Save;
    /** The latest change isn't in the storage, and nothing tries to save it any more. */
    failed?: Save;
    /** Goes up when nothing older may be saved here: after a clear, or a save of now. */
    saveCount: number;
    /** See `finishLoad`. */
    finishing?: Promise<void>;
    /** The app came back to it. If a save is still on its way, a load starts from that. */
    isBack?: boolean;
  }
  const createPlace = (): Place => ({
    options,
    storage: storage!,
    start: {},
    isLoaded: false,
    writeGeneration: 0,
    saveCount: 0,
  });
  let place = createPlace();
  /** Those that the app has left while a load or a save was on its way. */
  const leftPlaces = new Set<Place>();
  const forgetPlaces = () => {
    for (const at of leftPlaces) {
      if (!at.save && !at.finishing && !isLoading) leftPlaces.delete(at);
    }
  };
  /** Goes up each time the app leaves a place. */
  let leaveCount = 0;
  let isLeaving = false;

  /** Another place comes. What waits is saved in the old one first. */
  const leavePlace = (untold = hasUntoldNow, isLast = false) => {
    const at = place;
    isLeaving = true;
    try {
      // Twice, as a listener may change the store in answer to the first save.
      for (let pass = 0; pass < 2; pass++) {
        if (
          throttleTimer === undefined &&
          !(writeAfterLoad && at.isLoaded) &&
          !(at.failed && isLast && pass === 0) &&
          !((hasHydratedFlag || at.isLoaded) && untold())
        )
          break;
        cancelPendingWrite();
        // Something has changed since a clear, also if the store hasn't told it yet.
        writeAfterLoad = isCleared = false;
        if (pass === 0) waiting ??= at.failed && (at.save ?? at.failed);
        writeSafe(writeWaiting);
        // It may also have gone to another place itself.
        if (at !== place) return;
      }
      // Before a place was loaded, there may be more in it than what is in memory, and a
      // save would replace that. So such a change stays in the state only.
      if (writeAfterLoad && saveStatus === "saving") setSaveStatus("failed");
    } finally {
      isLeaving = false;
      if (at === place) writeAfterLoad = false;
    }
  };

  const isAlive = ({ generation, isRetry }: Save, at: Place) =>
    !isRetry || generation === at.writeGeneration;
  /** What a place is about to have: `null` for nothing, `undefined` if it has it all. */
  const unsavedIn = (at: Place) =>
    at.save && isAlive(at.save, at) ? at.save.entry : undefined;
  /** Nothing is written there any more that was meant to be until now. */
  const endSaves = (at: Place) => {
    at.writeGeneration++;
    at.saveCount++;
  };

  const isAt = (
    at: Place,
    name: string,
    from: PersistStorage<TPersistedState>,
  ) => at.options.name === name && isSameStorage(at.storage, from);

  const enterPlace = (
    newOptions: PersistOptions<TState, TPersistedState>,
    newStorage: PersistStorage<TPersistedState>,
  ) => {
    leaveCount++;
    leftPlaces.add(place);
    // Those are about the place that was cleared.
    isCleared = isAllCleared = isFresh = false;
    clearing = undefined;
    forgetPlaces();
    options = newOptions;
    storage = newStorage;
    place =
      [...leftPlaces].find((at) => isAt(at, options.name, newStorage)) ??
      createPlace();
    leftPlaces.delete(place);
    if (place.options.version !== options.version) place.start = {};
    place.options = options;
    place.storage = newStorage;
    place.isLoaded = false;
    place.failed = undefined;
    place.isBack = true;
    knowStart(NOTHING.at, { isUnsaved: true });
  };
  /** Whether a save from before the app came back is still on its way. */
  const followSave = () => {
    const { save } = place;
    if (!save?.promise || !isAlive(save, place) || isOutdated) return false;
    latestWrite = save;
    writeOnItsWay = save.promise;
    setSaveStatus("saving");
    return true;
  };

  const hydrationListeners = new Set<PersistListener<TState>>();
  const finishHydrationListeners = new Set<PersistListener<TState>>();

  // The partialized slice for the CURRENT source state — shared by
  // `saveMemory` and the throttle's immediate-removal check.
  const getPersistedSlice = ({ partialize } = options): TPersistedState =>
    partialize
      ? partialize(source.getState())
      : (source.getState() as unknown as TPersistedState);

  // Write-generation counter (sibling of `hydrationVersion`), one for each place: every
  // top-level
  // write event — setItem, skipPersist removal — starts a new generation, and
  // `destroy()` bumps it too. An in-flight `retryWrite` loop captured an older
  // generation and abandons SILENTLY on mismatch: a stale shrunk state must
  // never clobber fresher state (or resurrect a removed key).

  /** While `knowStart` isn't sure yet. */
  let starting: Partial<Known> | undefined;
  /** With `readNow`, the state of `knowStart` for a moment: the store may tell it only now. */
  let late: Known | undefined;
  let lastTime = 0;
  const store = source.store ?? source;
  /** Each write is later than the one before, so that the time tells which one is there. */
  const nextTime = () => (lastTime = Math.max(Date.now(), lastTime + 1));

  const toPlain = <T>(value: T): T =>
    source.toPlain ? source.toPlain(value) : value;

  // Envelope built fresh per attempt (retry included): always stamp
  // `timestamp` (cheap, backward compatible) so `maxAge` expiry has a basis;
  // `buster` only when configured. Both `buster` and `version` belong to the state, so
  // they are those of the beginning of the save.
  const buildEnvelope = (
    state: TPersistedState,
    { buster, version }: PersistOptions<TState, TPersistedState>,
    timestamp = nextTime(),
  ): StorageValue<TPersistedState> => ({
    state: toPlain(state),
    version,
    timestamp,
    ...(buster !== undefined ? { buster } : {}),
  });

  const attemptWrite = (at: Place, save: Save, state: TPersistedState) => {
    save.entry = buildEnvelope(state, save.options);
    if (!save.isRetry) save.slice = save.entry.state;
    return at.storage.setItem(at.options.name, save.entry);
  };

  /**
   * What the storage has for this entry. It is `old` itself, if that is the same, and
   * `undefined` when nobody can say. A text has the time of the entry in it. A list
   * leaves it out.
   */
  const formOf = (
    entry: StorageValue<TPersistedState>,
    old?: Form,
    from = storage!,
  ): Form | undefined => {
    try {
      const text = encodeOf.get(from)?.(entry);
      if (typeof text === "string") return text;
      const list = Array.isArray(old) ? old : [];
      return listAll({ ...entry, timestamp: 0 }, list);
    } catch {
      return undefined;
    }
  };

  /** The same for the state of now, if it was written. */
  const formOfState = (
    { at, form } = NOTHING,
    of = options,
    getSlice = () => getPersistedSlice(of),
  ): Form | undefined => {
    try {
      const state = getSlice();
      if (of.skipPersist?.(state)) return null;
      return formOf(buildEnvelope(state, of, at), form);
    } catch {
      return undefined;
    }
  };

  /** Whether a change is there that the store hasn't told yet, as Valtio and Vue do later. */
  const hasUntold = () => {
    const { known } = place;
    if (!known || needsReset || internalSetState || isDestroyed) return false;
    // With the options of then: another `version` is no change by the app.
    const form = formOfState(known, known.of);
    return form !== undefined && form !== known.form;
  };
  /** The same in a call. Most stores have told everything by then. */
  const hasUntoldNow = () => !!readNow?.(hasUntold);

  // The `retryWrite` loop, entered only after a first failure with the
  // option configured (contract on the `retryWrite` option JSDoc). Generation
  // checks before every callback invocation and before committing its result
  // keep a superseded loop from writing.
  const retryLoop = async (
    at: Place,
    save: Save,
    state: TPersistedState,
    firstError: unknown,
  ): Promise<boolean> => {
    // As it was when it failed: a store may have changed its lists in place since.
    let current = save.entry?.state ?? state;
    let error = firstError;
    let errorCount = 0;
    save.isRetry = true;
    while (true) {
      if (!isAlive(save, at)) return false; // superseded — abandon silently
      // Read at loop time so setOptions can swap it; gone mid-loop = give up.
      const retryWrite = at.options.retryWrite;
      if (!retryWrite) {
        reportError(error, "write", at.options);
        return false;
      }
      errorCount++;
      const next = await retryWrite({ state: current, error, errorCount });
      // Re-check after the (possibly async) callback: a newer write may have
      // landed while the shrunk state was computed — committing it would
      // clobber that fresher state.
      if (!isAlive(save, at)) return false;
      if (next === undefined) {
        reportError(error, "write", at.options); // give up: LAST error, exactly once
        return false;
      }
      // Nobody listens for the newer tabs of a place that the app has left.
      if (save.leaves !== leaveCount && at.start.hasLoaded) {
        const stamp = await peekSafely(at);
        if (!isAlive(save, at)) return false;
        const { version } = save.options;
        if (isNewer(stamp, at, version)) {
          if (version === options.version) becomeOutdated(at);
          else reportError(outdatedError(at.options.name), "write", at.options);
          return false;
        }
      }
      current = next;
      try {
        await attemptWrite(at, save, current);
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
    at: Place,
    save: Save,
    state: TPersistedState,
    canRetry = true,
    form?: Form,
  ): boolean | Promise<boolean> => {
    const onFailure = (error: unknown) => {
      if (!canRetry || !at.options.retryWrite) throw error; // → writeSafe's containment
      return retryLoop(at, save, state, error);
    };
    try {
      return know(at, save, form, attemptWrite(at, save, state), onFailure);
    } catch (error) {
      know(at, save, form, undefined, onFailure);
      if (at.known) at.known.isUnsaved = true;
      return onFailure(error);
    }
  };

  /**
   * From now on, the storage has what `save` writes, or nothing. A write that fails never
   * arrives. `form` is the one from the comparison. A text needs the new time.
   */
  const know = (
    at: Place,
    { entry, options: of }: Save,
    form: Form | undefined,
    result: void | Promise<void>,
    onFailure: (error: unknown) => boolean | Promise<boolean>,
  ): boolean | Promise<boolean> => {
    // A schema writes another entry, and then there is no text for this one yet.
    if (entry && typeof form === "string")
      form = textOf.get(entry) ?? formOf(entry, undefined, at.storage);
    const time = entry?.timestamp ?? nextTime();
    const mine: Known | undefined =
      form === undefined ? form : { at: time, form, of };
    // Without a form, `save` hasn't written what is in memory.
    if (mine) at.known = mine;
    if (!(result instanceof Promise)) return true;
    if (mine) mine.isUnsaved = true;
    return result.then(() => {
      if (mine) mine.isUnsaved = false;
      return true;
    }, onFailure);
  };

  /** What is in memory now. `before` is the save that was on its way. */
  const saveMemory = (
    at: Place,
    save: Save,
    before?: Save,
    canRetry?: boolean,
    state = getPersistedSlice(save.options),
  ): WriteResult | Promise<WriteResult> => {
    const { known } = at;
    const form = formOfState(known, save.options, () => state);
    at.isBack = false;
    at.isLoaded = true;
    // The one that `migrate` writes back comes before a change that waits for the load.
    if (at === place && !writeAfterLoad) waiting = undefined;
    if (known && !known.isUnsaved && form === known.form && isSure(form)) {
      // An older save may still be on its way.
      at.save = before;
      looking = look(at, state, canRetry);
      return "unchanged";
    }
    at.saveCount++;
    at.known = undefined;
    return saveSlice(at, save, state, canRetry, form);
  };

  const getPlainSlice = () => toPlain(getPersistedSlice());
  const getPlainState = () => toPlain(source.getState());
  /** In a call. */
  const writeWaiting = (at: Place, save: Save, before?: Save) =>
    saveMemory(
      at,
      save,
      before,
      true,
      readNow ? readNow(getPlainSlice) : waiting?.slice,
    );
  const keepWaiting = () => {
    waiting = undefined;
    if (readNow) return;
    try {
      waiting = {
        slice: getPlainSlice(),
        typed: place.isLoaded ? undefined : getPlainState(),
      };
    } catch {
      // Saving it reports that.
    }
  };

  const saveSlice = (
    at: Place,
    save: Save,
    state: TPersistedState,
    canRetry?: boolean,
    form?: Form,
  ): boolean | Promise<boolean> => {
    save.generation = ++at.writeGeneration;
    // skipPersist semantics are on the option JSDoc (evaluated against the
    // partialized slice). The removal is never retried (`retryWrite` covers
    // setItem only), but it DOES start a new generation above — a stale retry
    // loop must not resurrect a key the removal just deleted.
    if (save.options.skipPersist?.(state)) {
      save.entry = null;
      save.slice = toPlain(state);
      const removal = at.storage.removeItem(at.options.name);
      return know(at, save, null, removal, (error) => {
        throw error;
      });
    }
    return writeGuarded(at, save, state, canRetry, form);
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
  const look = async (at: Place, state: TPersistedState, canRetry = true) => {
    const { known } = at;
    // A load that has begun since brings what the storage has, whatever that is.
    const isToWrite = (entry: SavedStamp | null | undefined) =>
      at === place &&
      known !== undefined &&
      known === at.known &&
      !isLoading &&
      isMissing(known, entry);
    try {
      const answer = peek(at);
      const entry = answer instanceof Promise ? await answer : answer;
      if (!isToWrite(entry)) return;
      if (answer instanceof Promise) {
        const again = await peek(at);
        if (!isToWrite(again) || (entry && !again)) return;
      }
    } catch {
      return; // The next change of anything looks again.
    }
    // A store that changes in place may have changed this state too.
    const form = formOfState(known, options, () => state);
    if (form !== known!.form) return;
    at.saveCount++;
    canRetry &&= !isDestroyed;
    void writeSafe((_, save) => saveSlice(at, save, state, canRetry, form));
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

  const isNewer = (
    stamp: SavedStamp | null | undefined,
    { options: of, start }: Place,
    version = of.version,
    known = start.accepted,
  ) =>
    typeof stamp?.version === "number" &&
    stamp.version > (version ?? 0) &&
    // Without a timestamp, nobody can tell it from the one that was there at the start.
    !(
      known?.version === stamp.version &&
      (stamp.timestamp ?? known.timestamp) === known.timestamp
    ) &&
    !start.isAsking;

  const outdatedError = (name: string) =>
    new Error(
      `[persistStore] '${name}' was saved by a newer version of the app. This tab saves nothing until it is reloaded.`,
    );

  /** Contract on the `onOutdated` option JSDoc. */
  const becomeOutdated = ({ options: { name } } = place) => {
    const wasOutdated = isOutdated;
    // Before the status: a listener that changes the store must not save any more.
    isOutdated = true;
    setSaveStatus("failed");
    if (wasOutdated) return;
    cancelPendingWrite();
    // The places it has left, too: all of this tab is old.
    for (const at of [place, ...leftPlaces]) endSaves(at);
    latestWrite = writeOnItsWay = undefined;
    const error = outdatedError(name);
    if (options.onOutdated) {
      try {
        options.onOutdated();
      } catch (thrown) {
        reportError(thrown, "write");
      }
    } else {
      reportError(error, "write", { ...options, name });
    }
    inspection?.tell("outdated", error, name);
  };

  const peek = ({ options: { name }, storage: from } = place) =>
    from.peek ? from.peek(name) : from.getItem(name);

  /** For a load: what is wrong with the storage is told by the read that follows. */
  const peekSafely = (at: Place) => {
    try {
      const stamp = peek(at);
      return stamp instanceof Promise ? stamp.catch(() => null) : stamp;
    } catch {
      return null;
    }
  };

  /** Saving never waits for this. It only finds out whether to stop. */
  const lookForNewer = () => {
    // There is nothing to compare with before the start is known, and a load looks itself.
    const { start } = place;
    lookAgain = !!start.isAsking || (!hasHydratedFlag && !isWritingBack);
    if (isOutdated || !start.hasLoaded || lookAgain) return;
    const [version, known] = [hydrationVersion, start.accepted];
    const judge = (stamp: SavedStamp | null) => {
      if (
        version === hydrationVersion &&
        start === place.start &&
        isNewer(stamp, place, options.version, known)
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
    write: (
      at: Place,
      save: Save,
      before?: Save,
    ) => WriteResult | Promise<WriteResult> = saveMemory,
    at = place,
    of = at.options,
  ): WriteResult | Promise<WriteResult> => {
    if (isOutdated) {
      setSaveStatus("failed");
      return false;
    }
    // A save in a place that the app has left says nothing about the latest change.
    const { start } = at;
    const save: Save = {
      options: of,
      generation: at.writeGeneration,
      leaves: leaveCount,
    };
    const before = at.save;
    at.save = save;
    if (at === place) latestWrite = save;
    const end = (result: WriteResult): WriteResult => {
      const isSaved = result === true;
      // It has our version now, so whatever is newer from here on is from another tab.
      // `accepted` stays: a slow look that began before can still find that entry.
      if (isSaved) start.hasLoaded = true;
      if (at.save === save) {
        at.save = undefined;
        forgetPlaces();
      }
      const isNews = save === latestWrite || at !== place;
      if (save === latestWrite) {
        at.failed = result ? undefined : save;
        writeOnItsWay = undefined;
        if (throttleTimer === undefined)
          setSaveStatus(result ? "saved" : "failed");
      }
      if (isSaved && isNews)
        inspection?.tell("saved", undefined, at.options.name);
      return result;
    };
    const fail = (error: unknown): boolean => {
      try {
        reportError(error, "write", at.options);
      } finally {
        end(false);
      }
      return false;
    };
    try {
      const result = write(at, save, before);
      if (!(result instanceof Promise)) return end(result);
      save.promise = result.then(end, fail);
      if (save === latestWrite) {
        writeOnItsWay = save.promise;
        setSaveStatus("saving");
      }
      return save.promise;
    } catch (error) {
      return fail(error);
    }
  };

  let ownChangesHere = 0;
  const changeStore = (change: () => void): void => {
    ownChanges++;
    ownChangesHere++;
    try {
      change();
    } finally {
      void Promise.resolve().then(() => {
        ownChanges--;
        ownChangesHere--;
      });
    }
  };

  /** Not what is in memory, which may be from the next place by now. */
  const saveFor = (
    at: Place,
    state: TPersistedState,
    of: PersistOptions<TState, TPersistedState>,
  ) =>
    writeSafe(
      (_, save) => {
        save.generation = ++at.writeGeneration;
        return writeGuarded(at, save, state);
      },
      at,
      of,
    );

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
    // Or one that waited for a load, whose listeners call this or have loaded again.
    const isWaiting = writeAfterLoad && (hasHydratedFlag || isLoadedTwice);
    writeAfterLoad = false;
    if (throttleTimer === undefined && !isWaiting) return;
    cancelPendingWrite();
    writeSafe((at, save, before) => saveMemory(at, save, before, false));
  };

  // Subscribe-write entry point: immediate without `throttleMs`; otherwise
  // trailing throttle — EXCEPT skipPersist removals, which stay immediate (a
  // reset-to-default must drop the key now) and cancel any pending write (the
  // removal supersedes the older state it would have flushed).
  const scheduleWrite = () => {
    // A listener has changed the store because its last save went well, or didn't. That
    // must not wait for a timer that ends in the next place. See `leavePlace`.
    if (isLeaving) {
      writeAfterLoad = true;
      keepWaiting();
      return;
    }
    if (options.throttleMs === undefined || isOutdated) {
      writeSafe();
      return;
    }
    if (options.skipPersist?.(getPersistedSlice())) {
      cancelPendingWrite();
      writeSafe(); // takes saveMemory's removeItem branch
      return;
    }
    // Every coalesced setState supersedes older in-flight work NOW, not at
    // flush time — the retryWrite contract ("a newer setState abandons an
    // in-flight retry loop") must hold even while the newer state sits in
    // the timer, or a stale shrunk payload could land mid-window.
    place.writeGeneration++;
    if (!waiting) keepWaiting();
    // Before the status, whose listeners may leave this place: then it is saved here.
    // Later calls coalesce into the pending flush.
    throttleTimer ??= setTimeout(() => {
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
    setSaveStatus("saving");
  };

  /** Something has changed. `false` if that is only an answer to what Persist has changed. */
  const isRealChange = (): boolean => {
    if (!isCleared) return true;
    // Right after a clear, only what comes at the very moment of a load is one.
    if (ownChanges > ownChangesHere && (!starting || merging || moves.size)) {
      rememberMoved();
      return false;
    }
    isFresh = isAllCleared && openClears > 0;
    isCleared = isAllCleared = false;
    void Promise.resolve().then(() => (isFresh = false));
    return true;
  };

  // Retain the source subscription + registry unregister so `destroy()` can
  // detach both — otherwise a non-singleton persisted store (created per
  // mount/scope) leaks a subscription + registry entry per mount and keeps
  // writing after unmount.
  const sourceSubscription = source.subscribe(() => {
    // The persist-core-driven merge is not a user write.
    if (internalSetState || needsReset) return;
    // A change of now takes the place of one that waits, also if it takes that back.
    if (waiting) keepWaiting();
    // Nor is the load of another part of this store, or what the store tells only later. It
    // must not save what this tab has, since another tab may have saved something newer.
    const { known } = place;
    const isMoved = moves.size > 0 && isMovedBy(neighbour);
    if (
      starting
        ? merging === store
        : known &&
          (known === late ||
            isMoved ||
            known.isGone ||
            (loading.has(store) && !known.isUnsaved && isSure(known.form))) &&
          formOfState(known) === known.form
    )
      return;
    if (isMoved) return beMoved();
    changeCount++;
    if (!isRealChange()) return;
    if (starting) place.known = starting = undefined;
    if (!hasHydratedFlag) {
      // A user setState during an async hydrate — the gate drops it (a stale
      // flush would race the storage read); re-scheduled after settle.
      const now = place.known;
      if (now && isSure(now.form) && !hasUntold()) return;
      writeAfterLoad = true;
      if (!waiting) keepWaiting();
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
  const isStoredExpired = (
    stored: StorageValue<TPersistedState>,
    { buster, maxAge }: PersistOptions<TState, TPersistedState>,
  ): boolean => {
    if (maxAge !== undefined && Date.now() - (stored.timestamp ?? 0) > maxAge) {
      return true;
    }
    return buster !== undefined && stored.buster !== buster;
  };

  // Resolve a non-expired stored payload into the state to merge, running
  // `migrate` when versions differ. `state: undefined` = nothing usable
  // (version mismatch without a migrate fn — reported, not thrown).
  const resolveStoredState = async (
    stored: StorageValue<TPersistedState>,
    of: PersistOptions<TState, TPersistedState>,
  ): Promise<{ state: TPersistedState | undefined; migrated: boolean }> => {
    if (typeof stored.version === "number" && stored.version !== of.version) {
      if (of.migrate) {
        return {
          state: await of.migrate(stored.state, stored.version),
          migrated: true,
        };
      }
      reportError(
        new Error(
          `[persistStore] State loaded from storage couldn't be migrated — no migrate function provided`,
        ),
        "migrate",
        of,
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
    of: PersistOptions<TState, TPersistedState>,
  ): { expired: boolean; live: StorageValue<TPersistedState> | null } => {
    const expired = stored != null && isStoredExpired(stored, of);
    return { expired, live: stored != null && !expired ? stored : null };
  };

  // Merge step: land the resolved state into the source via the configured
  // merge (default shallow spread). `undefined` = nothing usable — the source
  // keeps its current/initial state.
  const applyResolvedState = (
    migratedState: TPersistedState | undefined,
    of: PersistOptions<TState, TPersistedState>,
  ) => {
    if (migratedState === undefined) return;
    const merge = of.merge ?? shallowSpreadMerge;
    // Mark this as persist-core's own setState so the subscribe gate doesn't
    // record it as a user write to re-schedule (the merge is not a write event).
    internalSetState = true;
    merging = store;
    loading.add(store);
    try {
      source.setState(() => merge(migratedState, source.getState()));
    } finally {
      internalSetState = false;
      merging = undefined;
      // Also after an error, since the store may have changed all the same.
      if (writeAfterLoad) keepWaiting();
      // Some stores, such as Valtio, tell it only after this.
      setTimeout(() => loading.delete(store), 0);
    }
  };

  /** Nobody has changed anything since. Not in a call, see `knowStart`. */
  const knowNow = (at: number, more?: Partial<Known>) => {
    starting = undefined;
    readKnownState(at, more);
    const mine = (late = place.known);
    void Promise.resolve().then(() => {
      if (late === mine) late = undefined;
    });
  };
  /** Persist has changed it, here or in another store. What `clearAll` has removed stays gone. */
  const rememberMoved = () =>
    knowNow(NOTHING.at, { isGone: (starting ?? place.known)?.isGone });
  const readKnownState = (at: number, more?: Partial<Known>) => {
    const form = formOfState({ at, form: null });
    place.known =
      form === undefined ? form : { at, form, of: options, ...more };
  };

  /**
   * At the start, after a clear and in a new place, nobody has changed anything yet. That
   * state is read a moment later: an effect of Vue, MobX or signals that attaches a store,
   * clears its storage or sets a name would run again with each change of what is read in it.
   *
   * The state may have changed until then, and some stores tell that a moment later still.
   * So whatever is told before the second moment is over is a change, except for what
   * a store tells while another part of it loads.
   */
  const knowStart = (at: number, more?: Partial<Known>) => {
    if (readNow) return readNow(() => knowNow(at, more));
    place.known = undefined;
    const mine = (starting = { ...more });
    void Promise.resolve()
      .then(() => {
        if (starting === mine) readKnownState(at, more);
      })
      .then(() => {
        if (starting === mine) starting = undefined;
      });
  };

  /** What a load has found. Asked before the merge, which may change it in place. */
  const readKnown = (
    stored: StorageValue<TPersistedState>,
    of: PersistOptions<TState, TPersistedState>,
  ): Known | undefined => {
    const text = encodeOf.has(storage!) ? textOf.get(stored) : undefined;
    const form = text ?? formOf(stored);
    const at = stored.timestamp ?? 0;
    return form === undefined ? form : { at, form, of };
  };

  /** `merge`, a codec or a schema may have made something else of what was loaded. */
  const knowLoaded = (loaded: Known | undefined) => {
    const form = formOfState(loaded);
    place.known = undefined;
    if (!loaded || form === undefined) return;
    if (form === loaded.form) place.known = loaded;
    // A change that came in while it loaded is saved now. The rest waits for a change.
    else if (!writeAfterLoad) place.known = { ...loaded, form, isOwed: true };
  };

  // Shared finish/fail epilogue: settle the post-rehydration callback, flip
  // the flag, notify finish-hydration listeners. Failed hydrate still ends
  // hydration — flip the flag or subscribe-writes stay gated forever.
  // The flag flips BEFORE the callbacks run so a throwing user callback
  // can't double-settle: the caller checks `hasHydratedFlag` and treats a
  // post-settle throw as report-only (listeners never run twice).
  const settleHydration = (
    at: Place,
    postRehydrationCallback:
      | ((state?: TState, error?: unknown) => void)
      | undefined,
    failure?: { error: unknown },
  ) => {
    hasHydratedFlag = at.isLoaded = true;
    arriving = undefined;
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
  const rememberStart = (at: Place, stored: SavedStamp | null | undefined) => {
    const { start } = at;
    // A copy, as a storage may hand out the object that it changes later.
    const accept = (stamp: SavedStamp | null | undefined) => {
      start.accepted = stamp
        ? { version: stamp.version, timestamp: stamp.timestamp }
        : undefined;
    };
    start.hasLoaded = true;
    accept(stored);
    if (stored || !at.storage.peek) return;
    // Nothing usable, but there may be an entry that a schema rejects. Loading doesn't
    // wait for the answer, and until then nobody can say that something is newer.
    // A reload in between doesn't change what was there, so its answer still counts.
    const question = (start.question = {});
    const answer = (stamp: SavedStamp | null) => {
      if (question !== start.question) return;
      start.isAsking = false;
      accept(stamp);
      if (lookAgain && start === place.start) lookForNewer();
    };
    try {
      const stamp = peek(at);
      if (!(stamp instanceof Promise)) return answer(stamp);
      start.isAsking = true;
      stamp.then(answer, () => answer(null));
    } catch {
      // The load has told what is wrong with the storage.
    }
  };

  /** The change that waited for the load, unless a listener of its end took it along. */
  const scheduleWaitingWrite = () => {
    // Such a listener may also have started another load. Then it waits for that one.
    if (!writeAfterLoad || !hasHydratedFlag) return;
    writeAfterLoad = false;
    scheduleWrite();
  };

  const hydrate = async (): Promise<void> => {
    if (!storage || needsReset) return;

    const currentVersion = ++hydrationVersion;
    // A change from before the first load. After one, it is a change that still waits for
    // the listeners of its end, and one of them has called this.
    if (!isLoading && !hasHydratedFlag) {
      const { at: time = NOTHING.at, isUnsaved, isGone } = place.known ?? {};
      if (writeAfterLoad && !starting) knowStart(time, { isUnsaved, isGone });
      writeAfterLoad = false;
    }
    isLoadedTwice = writeAfterLoad && (hasHydratedFlag || isLoadedTwice);
    hasHydratedFlag = isWritingBack = false;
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
    // write below capture fresh generations of their own. A save from before the app came
    // back to this place goes on: this load starts from what it saves.
    if (!place.isBack) place.writeGeneration++;
    let at = place;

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

    try {
      postRehydrationCallback = beginHydration();

      // One of these listeners may have gone to another place.
      at = place;
      const { name } = at.options;
      const { start } = at;
      const leaves = leaveCount;
      if (at.finishing) {
        await at.finishing;
        if (currentVersion !== hydrationVersion) return;
      }
      const generation = at.writeGeneration;
      /** What was saved on leaving is newer than what this load has read. */
      const isStale = () =>
        leaves !== leaveCount && generation !== at.writeGeneration;
      // Before the read, which may answer with what was there until the save ended.
      const from =
        at.isBack && at.save && isAlive(at.save, at) ? at.save : undefined;
      const unsaved = from?.entry;
      /** Whether it turned out that this tab is too old. */
      const isStopped = (stamp: SavedStamp | null | undefined) => {
        if (start !== at.start || !isNewer(stamp, at)) return false;
        becomeOutdated(at);
        // `onOutdated` may have started another load.
        if (currentVersion === hydrationVersion)
          settleHydration(at, postRehydrationCallback);
        return true;
      };
      // A save that ends meanwhile doesn't count: this may read what was there before it.
      // And a tab that is too old for one place is too old for all of them.
      const isReload = start.hasLoaded || isOutdated;
      lookAgain = !!start.isAsking;
      // A tab that has loaded before looks first: `maxAge`, `buster` and the clean-up of
      // a codec would delete the newer data.
      let first = isReload ? peekSafely(at) : null;
      // No `await` for localStorage, so that a load takes no longer than before.
      if (first instanceof Promise) first = await first;
      if (currentVersion !== hydrationVersion) return;
      if (isReload && isStopped(first)) return;
      const stored = await at.storage.getItem(name);
      if (currentVersion !== hydrationVersion) return;
      if (isReload && isStopped(stored)) return;
      if (!isReload && start === at.start) rememberStart(at, stored);

      const { expired, live } =
        unsaved === undefined
          ? partitionExpired(stored, at.options)
          : {
              expired: false,
              // Not the same lists, which the store may change in place.
              live:
                unsaved &&
                passText(unsaved, {
                  ...unsaved,
                  state: toPlain(unsaved.state),
                }),
            };
      if (expired && !isOutdated && !isStale()) {
        await at.storage.removeItem(name);
        if (currentVersion !== hydrationVersion) return;
      }

      errorPhase = "migrate";
      let resolved: Awaited<ReturnType<typeof resolveStoredState>>;
      let of: typeof options;
      do {
        // The options of now, or of when the app left this place. With yet another
        // `version` meanwhile, the state wouldn't fit any more.
        of = at.options;
        resolved = live
          ? await resolveStoredState(live, of)
          : { state: undefined, migrated: false };
        if (currentVersion !== hydrationVersion) return;
      } while (live && of.version !== at.options.version);
      errorPhase = "hydrate";

      // `migrate` may take its time, and its result is written back. Nobody listens for
      // the newer tabs of a place that the app has left.
      if (resolved.migrated && (lookAgain || leaves !== leaveCount)) {
        lookAgain = false;
        const stamp = await peekSafely(at);
        if (currentVersion !== hydrationVersion) return;
        if (isStopped(stamp)) return;
      }

      if (isStale()) {
        resolved.state = undefined;
        resolved.migrated = false;
      }
      // The report of a change from before may come only now.
      if (at === place && hasUntold() && isRealChange()) {
        writeAfterLoad = true;
        keepWaiting();
      }
      const loaded = live ? readKnown(live, of) : undefined;
      const apply = () =>
        changeStore(() => applyResolvedState(resolved.state, at.options));
      if (!arriving) apply();
      else if (makeMove({ by: neighbour, kind: arriving, store }, apply)) {
        stop(place);
        endLoading();
        setSaveStatus("failed");
        reportError(
          new Error(
            `[persistStore] '${name}' isn't saved any more: it has the same part of the store as another one, which was switched.`,
          ),
          "hydrate",
        );
        return;
      }
      // The app may have gone to another place, and taken this state along.
      if (at !== place) knowStart(NOTHING.at, { isUnsaved: true });
      else if (resolved.migrated) at.known = undefined;
      else if (live && resolved.state !== undefined) {
        knowLoaded(loaded);
        const { known } = at;
        if (known && from) {
          // It wasn't read from the storage. `retryWrite` may save something else.
          known.isUnsaved = true;
          void from.promise?.then((isSaved) => {
            if (isSaved && from.entry === unsaved) known.isUnsaved = false;
          });
        }
      }
      // Otherwise there was nothing to use, and what was known before is still right.

      if (resolved.migrated) {
        // State already hydrated + merged — a failing write-back is a "write"
        // error, not a failed hydration; `writeSafe` contains + reports it
        // (running the `retryWrite` loop when configured) and hydration
        // finishes normally. Not throttled — the write-back is one-shot.
        isWritingBack = true;
        if (leaves === leaveCount) await writeSafe(saveMemory, at, of);
        else if (resolved.state !== undefined)
          await saveFor(at, resolved.state, of);
        // A later load may be writing back by now.
        if (currentVersion === hydrationVersion) isWritingBack = false;
      }

      if (currentVersion !== hydrationVersion) return;

      // A version nobody can migrate says nothing here: its error is told already.
      if (resolved.state !== undefined) inspection?.tell("loaded");
      else if (!live) inspection?.tell(expired ? "expired" : "empty");
      settleHydration(at, postRehydrationCallback);
      // Re-schedule the write this hydrate cancelled on entry, OR a user
      // setState that the subscribe gate dropped during the async window: the
      // state it captured is still the current state (post-merge), and dropping
      // it would leave storage stale until the next setState.
      scheduleWaitingWrite();
    } catch (error: unknown) {
      if (currentVersion !== hydrationVersion) return;
      reportError(error, errorPhase, at.options);
      // `onError` may have started another load.
      if (currentVersion !== hydrationVersion) return;
      // A throw AFTER settleHydration (a throwing finish listener or
      // post-rehydration callback) is report-only: `hasHydratedFlag` is this
      // invocation's settled-sentinel (the version guard above excludes a
      // newer hydrate's flag reset), and settling again would re-run every
      // listener and let a second throw escape the fire-and-forget callers.
      if (hasHydratedFlag) return scheduleWaitingWrite();
      try {
        settleHydration(at, postRehydrationCallback, { error });
      } catch (settleError) {
        reportError(settleError, "hydrate", at.options);
      } finally {
        scheduleWaitingWrite();
      }
    }
  };

  /** Goes up with each call of `switchTo`. An older one gives up. */
  let switchCount = 0;
  let latestSwitch: Promise<void> | undefined;
  /** The state is still that of another user. Nothing is loaded or saved until it isn't. */
  let needsReset = false;
  /** The place of that user. */
  let lastPlace = place;
  const placeOfState = () =>
    needsReset && !isAt(lastPlace, place.options.name, place.storage)
      ? lastPlace
      : place;
  /** `switchTo` was called, and goes in a moment. */
  let isDeparting = false;
  /** The load under way belongs to a switch. */
  let arriving: Exclude<Move["kind"], "reset"> | undefined;
  let lastReset: (() => unknown) | undefined;
  /** Whether it is what the `reset` of another one has left here. */
  let isAsEmptied: (() => boolean) | undefined;
  /** Another one had emptied it, and a load has brought it back. Whether it is still that. */
  let isBroughtBack: (() => boolean) | undefined;
  /** For the devtools only. */
  let emptyState: TState | undefined;

  /**
   * Something was typed before the first load of a place was over, and the store is about
   * to have another state. So that load ends without the store.
   */
  const finishLoad = async (
    at: Place,
    of: PersistOptions<TState, TPersistedState>,
    typed: TState,
  ): Promise<void> => {
    const { saveCount, finishing } = at;
    try {
      await finishing;
      const unsaved = unsavedIn(at);
      const stored = unsaved ?? (await at.storage.getItem(of.name));
      if (at.start.hasLoaded && isNewer(stored, at, of.version))
        becomeOutdated(at);
      if (saveCount !== at.saveCount || isOutdated) return;
      if (!at.start.hasLoaded) rememberStart(at, stored);
      const { live } =
        unsaved === undefined
          ? partitionExpired(stored, of)
          : { live: unsaved };
      const { state } = live
        ? await resolveStoredState(live, of)
        : { state: undefined };
      const all =
        state === undefined
          ? typed
          : (of.merge ?? shallowSpreadMerge)(state, typed);
      const slice = of.partialize
        ? of.partialize(all)
        : (all as unknown as TPersistedState);
      if (saveCount !== at.saveCount) return;
      void writeSafe(
        (_, save) => saveSlice(at, save, slice, !isDestroyed),
        at,
        of,
      );
    } catch (error) {
      reportError(error, "hydrate", of);
    }
  };

  /**
   * Saves what waits. What was typed before the first load is over needs that load, too. So
   * for that, it returns what to do if the state is about to go. A call must not read the
   * store, see `waiting`.
   */
  const saveWaiting = (untold = hasUntoldNow): (() => void) | undefined => {
    const at = place;
    const of = options;
    if (
      clearing ||
      isFresh ||
      (isAllCleared && openClears > 0) ||
      (isCleared && !untold())
    ) {
      // It was saved since, and must go again.
      if (clearedCount !== at.saveCount) {
        Promise.resolve(clear(at)).catch((error) =>
          reportError(error, "write", of),
        );
      }
    } else if (isOutdated) {
      // This tab saves nothing.
    } else if (hasHydratedFlag || at.isLoaded) {
      leavePlace(untold, true);
    } else if (isLoading && (writeAfterLoad || untold())) {
      const typed = readNow
        ? readNow(getPlainState)
        : (waiting?.typed ?? getPlainState());
      return () => {
        const finishing = finishLoad(at, of, typed)
          .catch(throwLater)
          .finally(() => {
            if (at.finishing === finishing) at.finishing = undefined;
            forgetPlaces();
          });
        at.finishing = finishing;
      };
    }
    return undefined;
  };

  /** From here on, the state isn't the one of this place. */
  const stop = (at: Place) => {
    writeAfterLoad = hasHydratedFlag = false;
    arriving = waiting = undefined;
    cancelPendingWrite();
    hydrationVersion++;
    lastPlace = at;
    isLoading = needsReset = true;
  };

  /** The first moment of a switch. From here on, no change is for the old name. */
  const depart = () => {
    if (needsReset) return;
    const at = place;
    try {
      saveWaiting()?.();
    } catch (error) {
      // `onError` or `partialize` may throw. The next user must come all the same.
      throwLater(error);
    }
    stop(at);
  };

  /** Tells whether the state is still the same as now. */
  const watch = () => {
    const last = { at: NOTHING.at, form: formOfState(NOTHING) };
    return () =>
      formOfState({ ...last, form: last.form ?? null }) === last.form;
  };

  /** See `saveWaiting`. As long as another one resets. */
  let finishTyped: (() => void) | undefined;
  const neighbour: Neighbour = ({ kind, store: from }) => {
    if (needsReset || isDestroyed) return;
    const isReset = kind === "reset";
    let finish: typeof finishTyped;
    try {
      // The state of now, whatever the store has told.
      if (hasUntold()) waiting = undefined;
      finish = saveWaiting(hasUntold);
    } catch (error) {
      throwLater(error);
    }
    if (isReset) finishTyped = finish;
    const isSame = watch();
    return () => {
      if (isReset) isAsEmptied = watch();
      if (needsReset || isSame()) return;
      if (kind !== "return" || from !== store || !round.has(neighbour))
        return beMoved();
      // That was the state of somebody else.
      stop(place);
      api.switchTo(options.name, lastReset!).catch(() => {});
      return true;
    };
  };

  /** A switch of another one has changed the state here. That is no change of the app. */
  const beMoved = () => {
    // If a load is about to come on top, or it follows what was loaded, it can stay.
    if (!isMovedBy(neighbour, "reset") || !(place.isLoaded || finishTyped)) {
      rememberMoved();
      return;
    }
    finishTyped?.();
    finishTyped = undefined;
    stop(place);
    isBroughtBack = undefined;
    const turn = switchCount;
    const isAhead = round.has(neighbour);
    const comeBack = async (): Promise<void> => {
      if (isDestroyed || turn !== switchCount) return;
      needsReset = false;
      place.isBack = true;
      place.isLoaded = false;
      arriving = isAhead ? "load" : "return";
      rememberMoved();
      const isSame = watch();
      await hydrate();
      while (isLoading) await loadEnd();
      if (isAhead || turn !== switchCount) return moment();
      if (!isSame() && !isAsEmptied?.()) isBroughtBack = watch();
      await moment();
    };
    if (isAhead) {
      const back = moment()
        .then(comeBack)
        .finally(() => returning.delete(back));
      returning.add(back);
      return;
    }
    waitingToReturn.add(comeBack);
    // Whoever draws the state has to know that it isn't there.
    for (const cb of hydrationListeners) cb(source.getState());
    returnLater();
  };

  const goTo = async (
    name: string,
    reset: () => unknown,
    mine: number,
  ): Promise<void> => {
    const isOver = () => isDestroyed || mine !== switchCount;
    if (!isDeparting) depart();
    isDeparting = true;
    // So that other stores can depart too, before `reset` changes something they follow.
    await Promise.resolve();
    if (isDestroyed) throw destroyedError();
    if (isOver()) return;
    isDeparting = false;
    isLoading = true;
    enterPlace({ ...options, name }, storage!);
    const before = source.getState();
    // Some stores make a new object each time, and this says nothing then.
    const isStable = before === source.getState();
    const isStillThere = isBroughtBack?.() ? isBroughtBack : undefined;
    internalSetState = true;
    try {
      makeMove({ by: neighbour, kind: "reset", store }, () =>
        changeStore(() => {
          runReset(reset);
          if (isStillThere?.() && !(isStable && source.getState() !== before))
            throw new Error(
              `[persistStore] \`reset\` left the state of the last user in the store. '${name}' isn't loaded.`,
            );
        }),
      );
    } catch (error) {
      if (!isOver()) {
        endLoading();
        setSaveStatus("failed");
        // Whoever draws the state has to know that it isn't there.
        for (const cb of hydrationListeners) cb(before);
      }
      reportError(error, "hydrate");
      throw error;
    } finally {
      internalSetState = false;
    }
    if (isOver()) return;
    needsReset = isCleared = isAllCleared = isFresh = false;
    clearing = undefined;
    isBroughtBack = undefined;
    knowNow(NOTHING.at);
    if (inspection) {
      const state = source.getState();
      if (!source.toPlain && state === before && state !== emptyState) {
        console.warn(
          `[persistStore] \`reset\` didn't change the state. '${name}' starts with the one of the last user.`,
        );
      }
      emptyState = state;
    }
    // From here on, the status is about the next user.
    if (!followSave()) {
      latestWrite = writeOnItsWay = undefined;
      if (!isOutdated) setSaveStatus("saved");
    }
    if (isOver()) return;
    lastReset = reset;
    arriving = "load";
    await hydrate();
    // Another load may have taken over.
    while (isLoading) await loadEnd();
    if (isDestroyed) throw destroyedError();
    // What the app changes after this is a change again. And whatever this `reset` has
    // emptied of the next user is there.
    await moment();
    while (returning.size > 0) await Promise.all(returning);
  };

  // Register the clear callback only when a `registry` is wired. The closure
  // reads `api` (declared just below) only when invoked during
  // `registry.clearAll()` — long after `api` is bound — so the forward
  // reference is safe.
  const unregisterClear = options.registry?.register(async () => {
    // Everything goes, so nothing may come back into a place that was left either.
    for (const at of leftPlaces) endSaves(at);
    leftPlaces.clear();
    const at = placeOfState();
    const leaves = leaveCount;
    const mine = {};
    const clearHere = () => {
      const removal = clear(at);
      isAllCleared = isCleared;
      if (at === place) clearing = mine;
      return removal;
    };
    try {
      let removal = clearHere();
      let count = changeCount;
      // What changes until this is done goes with it: a store may tell a change from before
      // only now, or answer one of another store. But not when somebody else is there.
      let quiet = 0;
      for (let i = 0; i < 20 && quiet < 5 && leaves === leaveCount; i++) {
        quiet++;
        await removal;
        await Promise.resolve();
        if (count === changeCount || leaves !== leaveCount) continue;
        removal = clearHere();
        count = changeCount;
        quiet = 0;
      }
      await removal;
    } finally {
      void moment().then(() => {
        if (clearing === mine) clearing = undefined;
      });
    }
  });

  const clear = (at: Place): void | Promise<void> => {
    const isHere = at === place;
    if (isHere) {
      // Cancel any pending throttled write + supersede in-flight retryWrite
      // before removing the key — otherwise a pending timer or retry loop
      // resurrects the key after the clear (also affects registry.clearAll()).
      cancelPendingWrite();
      writeAfterLoad = false;
      waiting = undefined;
      knowStart(nextTime(), { isGone: openClears > 0 });
      isCleared = true;
      isFresh = isAllCleared = false;
      clearing = undefined;
      latestWrite = writeOnItsWay = undefined;
    } else {
      leftPlaces.add(at);
    }
    endSaves(at);
    at.failed = undefined;
    if (isHere) clearedCount = at.saveCount;
    // A listener of the status may go on to another place before this one is done. And
    // whoever comes back to it before the end must not read what is being removed.
    const save: Save = {
      options: at.options,
      generation: at.writeGeneration,
      leaves: leaveCount,
      entry: null,
    };
    at.save = save;
    const forget = () => {
      if (at.save === save) at.save = undefined;
      forgetPlaces();
    };
    let removal: Promise<void> | undefined;
    try {
      if (isHere) setSaveStatus("saved");
      const answer = at.storage.removeItem(at.options.name);
      if (answer instanceof Promise) removal = answer;
    } finally {
      if (removal) removal.then(forget, forget);
      else forget();
    }
    if (!inspection) return removal;
    const { tell } = inspection;
    const end = () => tell("cleared", undefined, at.options.name);
    return removal ? removal.then(end) : end();
  };

  const api: PersistApi<TState, TPersistedState> = {
    setOptions(newOptions) {
      const { name = options.name, storage: next = storage! } = newOptions;
      const isElsewhere =
        name !== options.name || !isSameStorage(next, storage!);
      const before = options;
      try {
        if (isElsewhere) leavePlace();
      } finally {
        // `onError` may throw. The next one must not go on in the old place for that.
        if (before !== options) {
          // A listener of the status has set something itself.
          api.setOptions(newOptions);
        } else {
          // Skip explicit `undefined` entries so `{ merge: undefined }` can't
          // clobber the default — only real values win.
          const merged = mergeDefined(options, newOptions);
          const isOtherVersion = merged.version !== options.version;
          // The code of a tab stays old, wherever it saves.
          if (isOtherVersion) isOutdated = false;
          if (isElsewhere) {
            enterPlace(merged, next);
            followSave();
          } else {
            if (isOtherVersion) place.start = {};
            if (merged.partialize !== options.partialize) waiting = undefined;
            place.options = options = merged;
            place.storage = storage = next;
          }
        }
      }
    },
    async switchTo(name, reset) {
      if (isDestroyed) throw destroyedError();
      const mine = ++switchCount;
      if (round.has(neighbour)) round = new WeakSet();
      round.add(neighbour);
      switches++;
      try {
        const going = goTo(name, reset, mine);
        // Unless a listener has gone on to yet another name by now.
        if (mine === switchCount) latestSwitch = going;
        else going.catch(() => {});
        let last: Promise<void> | undefined;
        while (last !== latestSwitch) {
          last = latestSwitch;
          try {
            await last;
          } catch (error) {
            if (last === latestSwitch) throw error;
          }
        }
      } finally {
        if (--switches === 0 && waitingToReturn.size > 0) returnLater();
      }
    },
    async flush() {
      let hasWaited = false;
      while (true) {
        if (isLoading) {
          await loadEnd();
          continue;
        }
        // A store may tell its last change only in a moment.
        if (!hasWaited && throttleTimer === undefined) {
          hasWaited = true;
          await Promise.resolve();
          continue;
        }
        if (throttleTimer !== undefined) {
          cancelPendingWrite();
          writeSafe(writeWaiting);
        }
        if (looking) {
          const mine = looking;
          await mine;
          if (looking === mine) looking = undefined;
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
    clearStorage: () => clear(placeOfState()),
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
      isDestroyed = true;
      neighbours.delete(asNeighbour);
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
      try {
        writePendingAtTeardown();
      } finally {
        // `onError` may throw.
        // Cancel any in-flight hydrate via the existing race guard — otherwise a
        // pending async getItem/migrate would still setState, flip the flag, and
        // (on the migrated path) re-write the storage key after teardown.
        hydrationVersion++;
        endLoading();
        // Supersede any in-flight retryWrite loop — it abandons silently at its
        // next generation check instead of writing after teardown.
        for (const at of [place, ...leftPlaces]) {
          // What was typed before a switch is still saved, once, when its load is over.
          if (at.finishing) at.writeGeneration++;
          else endSaves(at);
        }
      }
    },
  };

  inspection = inspect(source, api, {
    getStorage: () => storage,
    isOutdated: () => isOutdated,
    save() {
      place.known = undefined;
      if (hasHydratedFlag) writeSafe();
    },
  });

  // Weakly, so that a store that nobody destroys can still go away.
  const asNeighbour =
    typeof WeakRef === "undefined"
      ? { deref: () => neighbour }
      : new WeakRef(neighbour);
  neighbours.add(asNeighbour);
  if (inspection) emptyState = source.getState();
  // Nobody has changed anything yet, so there is nothing to save.
  knowStart(NOTHING.at);
  // After the devtools know the store, so that they hear of the first load too.
  if (!options.skipHydration) {
    void hydrate();
  }

  return api;
}
