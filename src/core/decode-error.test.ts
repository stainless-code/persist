import { describe, expect, it } from "bun:test";

import { createStandardSchemaStorage } from "../adapters/codecs/standard-schema";
import type { StandardSchemaV1 } from "../adapters/codecs/standard-schema";
import { withStandardSchema } from "../adapters/codecs/standard-schema";
import { MemoryStorage } from "../testing/memory-storage";
import { createMockSource } from "../testing/mock-source";
import { waitForHydration } from "../testing/wait-for-hydration";
import {
  createStorage,
  createJSONStorage,
  jsonCodec,
  persistSource,
} from "./persist-core";

type Errors = Array<{ phase: string; error: unknown }>;

function load(
  storage: ReturnType<typeof createJSONStorage<{ count: number }>>,
  errors: Errors,
) {
  const source = createMockSource({ count: 0 });
  const persist = persistSource(source, {
    name: "entry",
    storage: storage!,
    onError: (error, context) => errors.push({ phase: context.phase, error }),
  });
  return { source, persist };
}

describe("a broken saved entry tells onError", () => {
  it("reports a codec decode error with phase hydrate and keeps the defaults", async () => {
    const memory = new MemoryStorage();
    memory.setItem("entry", "{not json");
    const errors: Errors = [];

    const { source, persist } = load(
      createJSONStorage<{ count: number }>(() => memory),
      errors,
    );
    await waitForHydration(persist.hasHydrated);

    expect(source.state).toEqual({ count: 0 });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.phase).toBe("hydrate");
    expect(errors[0]!.error).toBeInstanceOf(Error);
    // Without clearCorruptOnFailure the entry stays in storage.
    expect(memory.getItem("entry")).toBe("{not json");
  });

  it("still removes the entry with clearCorruptOnFailure and reports once", async () => {
    const memory = new MemoryStorage();
    memory.setItem("entry", "{not json");
    const errors: Errors = [];
    const storage = createStorage<{ count: number }>(
      () => memory,
      jsonCodec<{ count: number }>(),
      { clearCorruptOnFailure: true },
    );

    const { source, persist } = load(
      storage as ReturnType<typeof createJSONStorage<{ count: number }>>,
      errors,
    );
    await waitForHydration(persist.hasHydrated);

    expect(source.state).toEqual({ count: 0 });
    expect(memory.getItem("entry")).toBeNull();
    expect(errors).toHaveLength(1);
    expect(errors[0]!.phase).toBe("hydrate");
  });

  it("a peek from another tab or the panel reports nothing", async () => {
    const memory = new MemoryStorage();
    memory.setItem("entry", "{not json");
    const errors: Errors = [];
    const storage = createJSONStorage<{ count: number }>(() => memory)!;

    // Looks before the load, as another tab or the devtools panel does.
    await storage.peek?.("entry");
    await storage.peek?.("entry");

    const { persist } = load(storage, errors);
    await waitForHydration(persist.hasHydrated);

    expect(errors).toHaveLength(1);
  });

  it("reports a custom codec decode throw with phase hydrate", async () => {
    const memory = new MemoryStorage();
    memory.setItem("entry", "boom");
    const errors: Errors = [];
    const storage = createStorage<{ count: number }>(() => memory, {
      encode: (value) => JSON.stringify(value),
      decode: () => {
        throw new Error("bad payload");
      },
    });

    const { source, persist } = load(
      storage as ReturnType<typeof createJSONStorage<{ count: number }>>,
      errors,
    );
    await waitForHydration(persist.hasHydrated);

    expect(source.state).toEqual({ count: 0 });
    expect(errors).toHaveLength(1);
    expect(errors[0]!.phase).toBe("hydrate");
    expect((errors[0]!.error as Error).message).toBe("bad payload");
  });

  it("reports an entry that a schema rejects, through the storage wrapper", async () => {
    const memory = new MemoryStorage();
    memory.setItem(
      "entry",
      JSON.stringify({ state: { count: "many" }, version: 0 }),
    );
    const errors: Errors = [];
    let stuck = 0;
    const schema: StandardSchemaV1<unknown, { count: number }> = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: (value: unknown) => {
          stuck++;
          const count = (value as { count?: unknown }).count;
          if (typeof count !== "number") {
            return { issues: [{ message: "count must be a number" }] };
          }
          return { value: { count } };
        },
      },
    };
    const inner = createJSONStorage<{ count: number }>(() => memory)!;
    const storage = withStandardSchema(inner, schema);

    const { source, persist } = load(
      storage as ReturnType<typeof createJSONStorage<{ count: number }>>,
      errors,
    );
    await waitForHydration(persist.hasHydrated);

    expect(source.state).toEqual({ count: 0 });
    expect(stuck).toBeGreaterThan(0);
    expect(errors).toHaveLength(1);
    expect(errors[0]!.phase).toBe("hydrate");
    expect((errors[0]!.error as Error).message).toBe("count must be a number");
  });

  it("reports a schema rejection through createStandardSchemaStorage", async () => {
    const memory = new MemoryStorage();
    memory.setItem("entry", JSON.stringify({ bad: true }));
    const errors: Errors = [];
    const schema = {
      "~standard": {
        version: 1 as const,
        vendor: "test",
        validate: () => ({ issues: [{ message: "missing count" }] }),
      },
    };
    const storage = createStandardSchemaStorage<{ count: number }>(
      () => memory,
      schema,
    );

    const { persist } = load(
      storage as ReturnType<typeof createJSONStorage<{ count: number }>>,
      errors,
    );
    await waitForHydration(persist.hasHydrated);

    expect(errors).toHaveLength(1);
    expect(errors[0]!.phase).toBe("hydrate");
    expect((errors[0]!.error as Error).message).toBe("missing count");
  });
});
