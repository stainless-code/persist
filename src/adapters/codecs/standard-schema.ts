// Standard Schema–gated codec + sync/async PersistStorage wraps — zero
// runtime deps; types vendored from https://standardschema.dev
// (StandardSchemaV1).
import type {
  CreateStorageOptions,
  PersistStorage,
  StateStorage,
  StorageCodec,
  StorageValue,
} from "../../core/persist-core";
import {
  createStorage,
  linkEntry,
  jsonCodec,
  PersistDecodeRethrowError,
} from "../../core/persist-core";

/**
 * Minimal vendored Standard Schema v1 types.
 * Vendoring keeps schema integration type-only and avoids a runtime dependency.
 *
 * @see https://standardschema.dev
 */
export interface StandardSchemaV1<Input = unknown, Output = Input> {
  readonly "~standard": StandardSchemaV1.Props<Input, Output>;
}

export declare namespace StandardSchemaV1 {
  export interface Props<Input = unknown, Output = Input> {
    readonly version: 1;
    readonly vendor: string;
    readonly validate: (
      value: unknown,
    ) => Result<Output> | Promise<Result<Output>>;
    readonly types?: Types<Input, Output> | undefined;
  }
  export type Result<Output> = SuccessResult<Output> | FailureResult;
  export interface SuccessResult<Output> {
    readonly value: Output;
    readonly issues?: undefined;
  }
  export interface FailureResult {
    readonly issues: ReadonlyArray<Issue>;
  }
  export interface Issue {
    readonly message: string;
    readonly path?: ReadonlyArray<PropertyKey | PathSegment> | undefined;
  }
  export interface PathSegment {
    readonly key: PropertyKey;
  }
  export interface Types<Input = unknown, Output = Input> {
    readonly input: Input;
    readonly output: Output;
  }
  export type InferInput<Schema extends StandardSchemaV1> = NonNullable<
    Schema["~standard"]["types"]
  >["input"];
  export type InferOutput<Schema extends StandardSchemaV1> = NonNullable<
    Schema["~standard"]["types"]
  >["output"];
}

/** Same options as `createStorage` (`clearCorruptOnFailure`). */
export type StandardSchemaStorageOptions = CreateStorageOptions;

const ASYNC_VALIDATE_SYNC_LANE_MESSAGE =
  "[@stainless-code/persist] Async Standard Schema validation is not supported — use withStandardSchemaAsync.";

function isAsyncValidateSyncLaneError(error: unknown): boolean {
  return (
    error instanceof PersistDecodeRethrowError ||
    (error instanceof Error &&
      error.message === ASYNC_VALIDATE_SYNC_LANE_MESSAGE)
  );
}

/**
 * The version of an entry whose state the schema rejects: it may be from a newer app.
 * There always is one, as `getItem` of the wrapper may delete what the schema rejects.
 */
const passPeek = <S>(
  storage: PersistStorage<S>,
): Pick<PersistStorage<S>, "peek"> => ({
  peek: (name) => (storage.peek ? storage.peek(name) : storage.getItem(name)),
});

/** The panel only looks, so nothing is cleaned up for it. The core has the same. */
function areDevtoolsLooking(): boolean {
  try {
    if (process.env.NODE_ENV === "development") {
      const key = Symbol.for("@stainless-code/persist/inspect/1");
      const world = globalThis as { [key: symbol]: { looking: number } };
      return world[key]!.looking > 0;
    }
  } catch {
    // No `process` without a bundler, or no devtools.
  }
  return false;
}

function validateSync<Output>(
  schema: StandardSchemaV1<unknown, Output>,
  input: unknown,
): Output {
  const result = schema["~standard"].validate(input);
  if (result instanceof Promise) {
    // Contain abandoned rejections — same pattern as persist-core write paths.
    void result.catch(() => {});
    // PersistDecodeRethrowError — createStorage must not clearCorrupt this.
    throw new PersistDecodeRethrowError(ASYNC_VALIDATE_SYNC_LANE_MESSAGE);
  }
  if (result.issues) {
    throw new Error(
      result.issues.map((i) => i.message).join("; ") || "Validation failed",
    );
  }
  return result.value;
}

async function validateAsync<Output>(
  schema: StandardSchemaV1<unknown, Output>,
  input: unknown,
): Promise<Output> {
  const result = await schema["~standard"].validate(input);
  if (result.issues) {
    throw new Error(
      result.issues.map((i) => i.message).join("; ") || "Validation failed",
    );
  }
  return result.value;
}

/**
 * Sync `~standard` codec for `state` only. Encode persists schema `value`
 * (defaults/transforms); throws → `onError` `"write"`. Decode failures →
 * corrupt path (`null` / `clearCorruptOnFailure`). Async validate throws
 * {@link PersistDecodeRethrowError} (not clearCorrupt under `createStorage`).
 * Envelope `version` / `timestamp` / `buster` are not schema-checked.
 */
export function standardSchemaCodec<Output>(
  schema: StandardSchemaV1<unknown, Output>,
): StorageCodec<Output> {
  return {
    encode: (value) => {
      const state = validateSync(schema, value.state);
      return JSON.stringify({ ...value, state });
    },
    decode: (raw) => {
      const envelope = JSON.parse(raw) as StorageValue<Output>;
      return { ...envelope, state: validateSync(schema, envelope.state) };
    },
    peek: (raw) => JSON.parse(raw) as StorageValue<Output>,
  };
}

/**
 * Sync `~standard` wrap over an existing `PersistStorage` (typed envelope
 * already decoded). Promise-aware for backend `getItem` only — async schemas
 * throw toward `withStandardSchemaAsync`.
 *
 * @example
 * ```ts
 * import { createIdbStorage } from "@stainless-code/persist/backends/idb";
 * import { withStandardSchema } from "@stainless-code/persist/codecs/standard-schema";
 *
 * const storage = withStandardSchema(createIdbStorage<Prefs>()!, prefs, {
 *   clearCorruptOnFailure: true,
 * });
 * ```
 */
export function withStandardSchema<S>(
  storage: PersistStorage<S>,
  schema: StandardSchemaV1<unknown, S>,
  options?: StandardSchemaStorageOptions,
): PersistStorage<S> {
  const check = <T>(value: StorageValue<T>) =>
    ({
      ...value,
      state: validateSync(schema, value.state),
    }) as StorageValue<unknown> as StorageValue<T>;
  const gate = (
    name: string,
    value: StorageValue<S> | null,
  ): StorageValue<S> | null => {
    if (value === null) return null;
    try {
      return linkEntry(check(value), value, check);
    } catch (error) {
      // Wrong lane (async ~standard on sync wrap) is a programmer error — never
      // treat as corrupt / clearCorrupt (would delete valid keys).
      if (isAsyncValidateSyncLaneError(error)) throw error;
      if (options?.clearCorruptOnFailure && !areDevtoolsLooking()) {
        // Best-effort cleanup; async removeItem must not leak unhandled rejection.
        try {
          const removal = storage.removeItem(name);
          if (removal instanceof Promise) void removal.catch(() => {});
        } catch {
          // sync removeItem throw — corrupt already neutralized by returning null
        }
      }
      return null;
    }
  };

  return {
    getItem(name) {
      const value = storage.getItem(name) ?? null;
      if (value instanceof Promise) {
        return value.then((resolved) => gate(name, resolved ?? null));
      }
      return gate(name, value);
    },
    setItem(name, value) {
      return storage.setItem(name, check(value));
    },
    removeItem(name) {
      return storage.removeItem(name);
    },
    ...passPeek(storage),
    raw: storage.raw,
  };
}

/**
 * Async `~standard` wrap over an existing `PersistStorage`. Awaits validate
 * (sync schemas OK). Prefer this for Yup / async refine; use
 * `withStandardSchema` when validate is sync. Forces async hydrate even over
 * `localStorage` — gate UI with `useHydrated` (same as IndexedDB).
 *
 * @example
 * ```ts
 * import { createJSONStorage } from "@stainless-code/persist";
 * import { withStandardSchemaAsync } from "@stainless-code/persist/codecs/standard-schema";
 *
 * const storage = withStandardSchemaAsync(
 *   createJSONStorage<Prefs>(() => localStorage)!,
 *   yupSchema,
 * );
 * ```
 */
export function withStandardSchemaAsync<S>(
  storage: PersistStorage<S>,
  schema: StandardSchemaV1<unknown, S>,
  options?: StandardSchemaStorageOptions,
): PersistStorage<S> {
  /** Many schemas answer at once here, too. One that doesn't is asked only once. */
  let isLater = false;
  const check = <T>(value: StorageValue<T>): StorageValue<T> => {
    if (isLater) return value;
    try {
      const state = validateSync(schema, value.state);
      return { ...value, state } as StorageValue<unknown> as StorageValue<T>;
    } catch (error) {
      isLater = isAsyncValidateSyncLaneError(error);
      return value;
    }
  };
  return {
    async getItem(name) {
      const value = (await storage.getItem(name)) ?? null;
      if (value === null) return null;
      try {
        const state = await validateAsync(schema, value.state);
        return linkEntry({ ...value, state }, value, check);
      } catch {
        if (options?.clearCorruptOnFailure && !areDevtoolsLooking()) {
          try {
            await storage.removeItem(name);
          } catch {
            // best-effort cleanup — corrupt already neutralized by returning null
          }
        }
        return null;
      }
    },
    async setItem(name, value) {
      const state = await validateAsync(schema, value.state);
      await storage.setItem(name, { ...value, state });
    },
    async removeItem(name) {
      await storage.removeItem(name);
    },
    ...passPeek(storage),
    raw: storage.raw,
  };
}

/**
 * Build a Standard Schema–gated `PersistStorage` over any string-keyed
 * `StateStorage`. JSON sugar over `withStandardSchema` — pass a schema that
 * implements sync `~standard`.
 *
 * @example
 * ```ts
 * import { z } from "zod";
 * const prefs = z.object({ theme: z.enum(["light", "dark"]) });
 * const storage = createStandardSchemaStorage<{ theme: "light" | "dark" }>(
 *   () => localStorage,
 *   prefs,
 *   { clearCorruptOnFailure: true },
 * );
 * ```
 */
export function createStandardSchemaStorage<Output>(
  getStorage: () => StateStorage,
  schema: StandardSchemaV1<unknown, Output>,
  options?: StandardSchemaStorageOptions,
): PersistStorage<Output> | undefined {
  const inner = createStorage(getStorage, jsonCodec<Output>(), options);
  if (!inner) return;
  return withStandardSchema(inner, schema, options);
}

/**
 * JSON sugar over `withStandardSchemaAsync` for async `~standard` schemas
 * (Yup, async refine). Sync schemas also work through this lane. Forces async
 * hydrate even over `localStorage` — gate UI with `useHydrated`.
 *
 * @example
 * ```ts
 * import { createStandardSchemaStorageAsync } from "@stainless-code/persist/codecs/standard-schema";
 *
 * // Pass any async ~standard schema (Yup, async refine, …).
 * const storage = createStandardSchemaStorageAsync<Prefs>(
 *   () => localStorage,
 *   yupSchema,
 *   { clearCorruptOnFailure: true },
 * );
 * ```
 */
export function createStandardSchemaStorageAsync<Output>(
  getStorage: () => StateStorage,
  schema: StandardSchemaV1<unknown, Output>,
  options?: StandardSchemaStorageOptions,
): PersistStorage<Output> | undefined {
  const inner = createStorage(getStorage, jsonCodec<Output>(), options);
  if (!inner) return;
  return withStandardSchemaAsync(inner, schema, options);
}
