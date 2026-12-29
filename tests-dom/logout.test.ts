import { describe, expect, it } from "vitest";

import { createPersistRegistry, createStorage, jsonCodec } from "../src/core";
import type { PersistOptions } from "../src/core";
import {
  FORMS,
  saved,
  settle,
  slow,
  START,
  startFresh,
  STORAGES,
  STORES,
} from "./stores";
import type { Prefs, Slice } from "./stores";

// An app changes something, clears everything and hands over, all in one go.

startFresh();

const ALL = Object.entries({ ...STORES, ...FORMS });

describe.each(ALL)("a logout with %s", (_, make) => {
  describe.each(STORAGES)(
    "in a storage that answers %s",
    (__, ms, throttleMs) => {
      const options = (name: string): PersistOptions<Prefs, Slice> => ({
        name,
        partialize: ({ secret: _, ...rest }) => rest,
        storage: createStorage(
          () => (ms ? slow(ms) : localStorage),
          jsonCodec(),
        ),
        throttleMs,
      });
      const open = async (name = "cart") => {
        const registry = createPersistRegistry();
        const store = make();
        const api = store.persist({ ...options(name), registry });
        await settle(10);
        store.change({ notes: ["ada's"], secret: "ada's" });
        await settle(30);
        expect(JSON.stringify(saved(name))).toContain("ada's");
        return { ...store, api, clearAll: registry.clearAll, name };
      };
      type Opened = Awaited<ReturnType<typeof open>>;

      const ORDERS: Record<
        string,
        (all: Opened, next: string) => Promise<unknown> | void
      > = {
        "change, clear, switch": ({ api, change, clearAll, reset }, next) => {
          change({ theme: "bye" });
          void clearAll();
          return api.switchTo(next, reset);
        },
        "change, clear and wait, switch": async (
          { api, change, clearAll, reset },
          next,
        ) => {
          change({ theme: "bye" });
          await clearAll();
          return api.switchTo(next, reset);
        },
        "clear, change, switch": ({ api, change, clearAll, reset }, next) => {
          void clearAll();
          change({ theme: "bye" });
          return api.switchTo(next, reset);
        },
        "clear and wait, change, switch": async (
          { api, change, clearAll, reset },
          next,
        ) => {
          await clearAll();
          change({ theme: "bye" });
          return api.switchTo(next, reset);
        },
        "clear, switch, change": ({ api, change, clearAll, reset }, next) => {
          void clearAll();
          const switched = api.switchTo(next, reset);
          change({ theme: "bye" });
          return switched;
        },
        "change, switch, clear": ({ api, change, clearAll, reset }, next) => {
          change({ theme: "bye" });
          const switched = api.switchTo(next, reset);
          void clearAll();
          return switched;
        },
        "change, clear this one, switch": ({ api, change, reset }, next) => {
          change({ theme: "bye" });
          void api.clearStorage();
          return api.switchTo(next, reset);
        },
        "clear this one, switch, change": async (
          { api, change, reset },
          next,
        ) => {
          await api.clearStorage();
          const switched = api.switchTo(next, reset);
          change({ theme: "bye" });
          return switched;
        },
        "change, switch and clear in `reset`": (
          { api, change, reset },
          next,
        ) => {
          change({ theme: "bye" });
          return api.switchTo(next, () => {
            void api.clearStorage();
            reset();
          });
        },
      };

      it.each(Object.entries(ORDERS))(
        "leaves nothing: %s",
        async (___, logout) => {
          for (const next of ["cart", "next"]) {
            const all = await open();
            await logout(all, next);
            expect(all.read()).toEqual(START);
            expect(all.api.hasHydrated()).toBe(true);
            await settle(40);
            expect(all.read()).toEqual(START);
            expect({ ...localStorage }).toEqual({});

            all.change({ theme: "bea's" });
            await settle(30);
            expect(JSON.stringify(saved(next))).toContain("bea's");
            expect(JSON.stringify({ ...localStorage })).not.toContain("ada's");
            expect(JSON.stringify({ ...localStorage })).not.toContain("bye");
            // Whoever comes after that cleared nothing, and finds everything again.
            await all.api.switchTo("third", all.reset);
            await settle(30);
            expect(JSON.stringify(saved(next))).toContain("bea's");
            all.api.destroy();
            localStorage.clear();
          }
        },
      );

      it("loses nothing without a clear", async () => {
        const { api, change, read, reset } = await open("ada");
        change({ theme: "bye" });
        await api.switchTo("next", reset);
        expect(read()).toEqual(START);
        await settle(30);
        expect(saved("ada")).toMatchObject({ notes: ["ada's"], theme: "bye" });
        expect(saved("next")).toBeUndefined();
        api.destroy();
      });

      it("leaves nothing of a store that follows another one", async () => {
        for (const isTogether of [true, false]) {
          const registry = createPersistRegistry();
          const [first, second] = [make(), make()];
          const one = first.persist({ ...options("one"), registry });
          const two = second.persist({ ...options("two"), registry });
          await settle(10);
          // As with a cart that takes the currency of the settings.
          let isFollowing = false;
          const follow = () => {
            if (isFollowing) return;
            isFollowing = true;
            second.change({ theme: (first.read() as Prefs).theme });
            isFollowing = false;
          };
          first.change({ theme: "dark" });
          follow();
          second.change({ notes: ["ada's"] });
          await settle(30);
          const resetFirst = () => {
            first.reset();
            follow();
          };
          void registry.clearAll();
          const switched = one.switchTo("one", resetFirst);
          if (!isTogether) await switched;
          await Promise.all([switched, two.switchTo("two", second.reset)]);
          await settle(40);
          expect(second.read()).toEqual(START);
          expect({ ...localStorage }).toEqual({});
          one.destroy();
          two.destroy();
        }
      });
    },
  );
});
