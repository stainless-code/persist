import { describe, expect, it } from "vitest";

import { createPersistRegistry, createStorage, jsonCodec } from "../src/core";
import {
  FORMS,
  saved,
  settle,
  slow,
  startFresh,
  STORAGES,
  STORES,
} from "./stores";

startFresh();

describe.each(Object.entries({ ...STORES, ...FORMS }))(
  "clearing %s",
  (_, make) => {
    describe.each(STORAGES)(
      "in a storage that answers %s",
      (__, ms, throttleMs) => {
        const open = async () => {
          const registry = createPersistRegistry();
          const { change, persist } = make();
          const api = persist({
            name: "cart",
            partialize: ({ secret: _, ...rest }) => rest,
            registry,
            storage: createStorage(
              () => (ms ? slow(ms) : localStorage),
              jsonCodec(),
            ),
            throttleMs,
          });
          await settle(10);
          change({ notes: ["ada's"] });
          await settle(30);
          expect(saved("cart")!.notes).toEqual(["ada's"]);
          return { api, change, clearAll: registry.clearAll };
        };

        it("takes a change right before it along", async () => {
          for (const how of ["clearAll", "clearStorage"] as const) {
            const { api, change, clearAll } = await open();
            change({ theme: "bye" });
            await (how === "clearAll" ? clearAll() : api.clearStorage());
            await settle(30);
            expect(saved("cart")).toBeUndefined();
            expect(api.getSaveStatus()).toBe("saved");
            api.destroy();
          }
        });

        it("saves the next change again, also one right after it", async () => {
          for (const isLater of [false, true]) {
            const { api, change } = await open();
            change({ theme: "bye" });
            void api.clearStorage();
            if (isLater) await settle(30);
            change({ theme: "hello" });
            await settle(40);
            expect(saved("cart")).toMatchObject({
              notes: ["ada's"],
              theme: "hello",
            });
            api.destroy();
          }
        });

        it("leaves the next name alone, and gives it nothing of what was cleared", async () => {
          localStorage.setItem(
            "bea",
            '{"state":{"notes":["bea\'s"]},"version":0}',
          );
          const { api, change, clearAll } = await open();
          change({ theme: "bye" });
          void clearAll();
          api.setOptions({ name: "bea" });
          await api.rehydrate();
          await settle(30);
          expect(saved("cart")).toBeUndefined();
          expect(JSON.stringify(saved("bea"))).toContain("bea's");
          api.destroy();
        });
      },
    );
  },
);
