import { beforeAll, describe, expect, it, mock } from "bun:test";
import { realpathSync } from "node:fs";
import { dirname, join } from "node:path";

import { toHydrationSignal } from "../../core/hydration";
import { createJSONStorage, persistSource } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { createMockSource } from "../../testing/mock-source";

// Bun resolves `solid-js` to the SSR build (`createEffect` is a no-op). Point
// both the test and `solid` at the client build for reactive coverage. The one for
// development also refuses what Solid doesn't allow.
const solid2 = dirname(
  realpathSync(Bun.resolveSync("solid-js-2/package.json", import.meta.dir)),
);
const clientBuilds = {
  "Solid 1": () => import("solid-js/dist/dev.js" as "solid-js"),
  "Solid 2": () => import(join(solid2, "dist/solid.dev.js")),
};
// Solid 2 has its signals in a package of their own, which has such a build as well.
const signals = Bun.resolveSync("@solidjs/signals", solid2);
void mock.module(signals, () => import(join(dirname(signals), "../dev.js")));

type Solid = typeof import("solid-js");
let solid: Solid;
// `./solid` is loaded once, so what it calls goes to the version of the running test.
void mock.module("solid-js", () => ({
  createSignal: (...args: Parameters<Solid["createSignal"]>) =>
    solid.createSignal(...args),
  onCleanup: (run: () => void) => solid.onCleanup(run),
}));
const { useHydrated } = await import("./solid");

const createRoot: Solid["createRoot"] = (run) => solid.createRoot(run);
/** Solid 2 wants a second function, and Solid 1 takes it for a value that nobody reads. */
const watch = (run: () => void) => solid.createEffect(run, () => {});

function createFakeSignal() {
  let hydrated = false;
  const listeners = new Set<() => void>();
  return {
    subscribeHydrated: (listener: () => void) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    isHydrated: () => hydrated,
    set: (value: boolean) => {
      hydrated = value;
      listeners.forEach((l) => l());
    },
    listenerCount: () => listeners.size,
  };
}

/** Solid schedules effects as microtasks — flush before asserting on `last`. */
async function flushEffects() {
  for (let i = 0; i < 5; i++) {
    await new Promise<void>((resolve) => queueMicrotask(resolve));
  }
}

describe.each(["Solid 1", "Solid 2"] as const)(
  "useHydrated in %s",
  (version) => {
    beforeAll(async () => {
      solid = await clientBuilds[version]();
    });

    it("returns always-true accessor for null signal", () => {
      const h = useHydrated(null);
      expect(h()).toBe(true);
      expect(h()).toBe(true);
    });

    it("reflects isHydrated and updates reactively", async () => {
      const signal = createFakeSignal();
      await createRoot(async (dispose: () => void) => {
        const h = useHydrated(signal);
        let last: boolean | undefined;
        watch(() => {
          last = h();
        });
        await flushEffects();
        expect(last).toBe(false);
        signal.set(true);
        await flushEffects();
        expect(last).toBe(true);
        signal.set(false);
        await flushEffects();
        expect(last).toBe(false);
        dispose();
      });
    });

    it("starts with true when the state is already loaded", async () => {
      const signal = createFakeSignal();
      signal.set(true);
      createRoot((dispose: () => void) => {
        expect(useHydrated(signal)()).toBe(true);
        dispose();
      });
    });

    it("notices a load that ends while it subscribes", async () => {
      const signal = createFakeSignal();
      const { subscribeHydrated } = signal;
      signal.subscribeHydrated = (listener) => {
        signal.set(true);
        return subscribeHydrated(listener);
      };
      await createRoot(async (dispose: () => void) => {
        const h = useHydrated(signal);
        await flushEffects();
        expect(h()).toBe(true);
        dispose();
      });
    });

    it("cleans up subscription on scope dispose", async () => {
      const signal = createFakeSignal();
      await createRoot(async (dispose: () => void) => {
        const h = useHydrated(signal);
        let last: boolean | undefined;
        watch(() => {
          last = h();
        });
        await flushEffects();
        expect(last).toBe(false);
        expect(signal.listenerCount()).toBe(1);
        dispose();
        await flushEffects();
        expect(signal.listenerCount()).toBe(0);
        expect(() => signal.set(true)).not.toThrow();
        await flushEffects();
        expect(last).toBe(false);
      });
    });

    it("follows a load that the component itself starts", async () => {
      const source = createMockSource({ count: 0 });
      const errors: unknown[] = [];
      const saved = persistSource(source, {
        name: "k",
        storage: createJSONStorage(() => ({
          getItem: async () => '{"state":{"count":7},"version":0}',
          setItem: () => {},
          removeItem: () => {},
        })),
        onError: (error) => errors.push(error),
        // Only the first one changes what the page sees.
        skipHydration: true,
      });
      const seen: [boolean, number][] = [];
      let loading: void | Promise<void> = undefined;
      const stop = createRoot((dispose: () => void) => {
        const h = useHydrated(toHydrationSignal(saved));
        watch(() => {
          seen.push([h(), source.state.count]);
        });
        source.setState(() => ({ count: 1 }));
        loading = saved.rehydrate();
        return dispose;
      });
      await loading;
      await flushEffects();
      expect(errors).toEqual([]);
      expect(seen.at(-1)).toEqual([true, 7]);
      stop();
      saved.destroy();
    });
  },
);

describe("solid dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./solid.ts", import.meta.url));
});
