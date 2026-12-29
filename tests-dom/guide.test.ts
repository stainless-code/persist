import { readFileSync } from "node:fs";
import { join } from "node:path";

import { describe, expect, it } from "vitest";

import { createPersistRegistry, createStorage, jsonCodec } from "../src/core";
import type { PersistApi, PersistOptions, StateStorage } from "../src/core";
import {
  FORMS,
  fresh,
  save,
  saved,
  settle,
  slow,
  START,
  startFresh,
  STORAGES,
  STORES,
} from "./stores";
import type { Case, Prefs, Slice } from "./stores";

// Runs the code of the guide, word for word, for each store.

const guide = readFileSync(
  join(import.meta.dirname, "../apps/docs/content/guides/several-users.mdx"),
  "utf8",
);

/** The example with this text in it, without what only TypeScript needs. */
const example = (text: string): string => {
  const [code, ...others] = [...guide.matchAll(/^```tsx?.*\n([^]*?)^```$/gm)]
    .map(([, block]) => block!)
    .filter((block) => block.includes(text));
  expect(others).toEqual([]);
  return code!
    .replaceAll(/^import .*\n/gm, "")
    .replaceAll(/^export /gm, "")
    .replaceAll("userId: string", "userId");
};
const run = (
  code: string,
  scope: Record<string, unknown>,
  names: string[],
): Record<string, any> =>
  // eslint-disable-next-line no-new-func -- the code is from this repo
  new Function(...Object.keys(scope), `${code}\nreturn { ${names.join()} };`)(
    ...Object.values(scope),
  );

const rows = new Map(
  [...guide.matchAll(/^\| (.*?) \| `(.*?)`/gm)].map(([, store, code]) => [
    store!.replace(/^\[(.*)\].*/, "$1"),
    code!,
  ]),
);

startFresh();

const ALL = Object.entries({ ...STORES, ...FORMS }).filter(
  ([, make]) => make().guide,
);

it("has a row in the table for each store", () => {
  expect([...rows.keys()].sort()).toEqual(
    [...new Set(ALL.map(([, make]) => make().guide))].sort(),
  );
});

describe.each(ALL)("the guide for several users, with %s", (_, make) => {
  describe.each(STORAGES)(
    "in a storage that answers %s",
    (__, ms, throttleMs) => {
      const backend = (): StateStorage => (ms ? slow(ms) : localStorage);
      /** What the examples expect to be there. `prefs` and `cart` are two of this store. */
      const app = (from: () => StateStorage = backend) => {
        const stores = { prefs: make(), cart: make() };
        const apis: PersistApi<any, any>[] = [];
        const empty = ({ guide: row, scope }: Case) =>
          run(
            `const emptyIt = () => { ${rows.get(row)!} };`,
            // The form of the guide has other fields.
            { ...scope, createEmpty: fresh, ...fields(scope) },
            ["emptyIt"],
          ).emptyIt as () => void;
        /** What the few lines for TanStack Store need. The items are the notes. */
        const handle = (which: Case) => {
          const state = () => ({ items: (which.read() as Prefs).notes });
          return {
            which,
            get state() {
              return state();
            },
            setState: (
              update: (all: { items: string[] }) => { items: string[] },
            ) => which.change({ notes: update(state()).items }),
          };
        };
        const scope = {
          cart: handle(stores.cart),
          createPersistRegistry,
          emptyCart: empty(stores.cart),
          emptyPrefs: empty(stores.prefs),
          persistStore: (
            { which }: { which: Case },
            options: PersistOptions<Prefs, Slice>,
          ) => {
            const api = which.persist({
              partialize: ({ secret: ___, ...rest }) => rest,
              throttleMs,
              ...options,
            });
            apis.push(api);
            return api;
          },
          prefs: handle(stores.prefs),
          storage: createStorage<Slice>(from, jsonCodec()),
        };
        return {
          ...stores,
          scope,
          stop: () => {
            for (const api of apis) api.destroy();
          },
        };
      };
      const fields = (scope: Record<string, unknown>) =>
        "form" in scope
          ? {
              form: {
                reset: () => (scope.form as any).reset(fresh()),
              },
            }
          : {};
      const LOGOUT = () => example("function logout()");
      const LOGIN = () =>
        example("await Promise.all([\n    savedPrefs.switchTo(`");
      const start = async (from?: () => StateStorage) => {
        const all = app(from);
        const code = run(`${LOGOUT()}\n${LOGIN()}`, all.scope, [
          "onLogin",
          "logout",
          "savedPrefs",
          "savedCart",
        ]);
        await settle(10);
        return { ...all, ...code } as typeof all & {
          onLogin: (userId: string) => Promise<void>;
          logout: () => Promise<void>;
          savedPrefs: PersistApi<any, any>;
          savedCart: PersistApi<any, any>;
        };
      };
      const text = () => JSON.stringify({ ...localStorage });

      it("logs in, out, and somebody else in", async () => {
        const { cart, logout, onLogin, prefs, stop } = await start();
        await onLogin("ada");
        prefs.change({ theme: "ada's", secret: "ada's" });
        cart.change({ notes: ["ada's"] });
        await settle(30);
        expect(saved("app:prefs:ada")!.theme).toBe("ada's");
        expect(saved("app:cart:ada")!.notes).toEqual(["ada's"]);

        cart.change({ notes: ["ada's", "ada's last"] });
        await logout();
        expect(prefs.read()).toEqual(START);
        expect(cart.read()).toEqual(START);
        await settle(30);
        expect(text()).not.toContain("ada's");

        await onLogin("bea");
        expect(prefs.read()).toEqual(START);
        cart.change({ notes: ["bea's"] });
        await settle(30);
        expect(saved("app:cart:bea")!.notes).toEqual(["bea's"]);
        expect(text()).not.toContain("ada's");
        stop();
      });

      it("shows nothing after a logout that can't remove the entry", async () => {
        const { cart, logout, onLogin, stop } = await start(() => ({
          ...backend(),
          getItem: (name) => backend().getItem(name),
          setItem: (name, raw) => backend().setItem(name, raw),
          removeItem: () => {
            throw new Error("blocked");
          },
        }));
        await onLogin("ada");
        cart.change({ notes: ["ada's"] });
        await settle(30);
        const told: string[] = [];
        await run(
          `const go = async () => { ${example("alert(")} };`,
          { alert: (message: string) => told.push(message), logout },
          ["go"],
        ).go();
        expect(told).toHaveLength(1);
        await settle(30);
        expect(cart.read()).toEqual(START);
        await onLogin("bea");
        expect(cart.read()).toEqual(START);
        await settle(30);
        expect(saved("app:cart:ada")!.notes).toEqual(["ada's"]);
        stop();
      });

      it("keeps the entries for the next login without `clearAll`", async () => {
        const all = app();
        const code = LOGOUT();
        const without = code.replace("    registry.clearAll(),\n", "");
        expect(without).not.toBe(code);
        const { logout, onLogin } = run(`${without}\n${LOGIN()}`, all.scope, [
          "onLogin",
          "logout",
        ]);
        await settle(10);
        await onLogin("ada");
        all.cart.change({ notes: ["ada's"] });
        await logout();
        expect(all.cart.read()).toEqual(START);
        await onLogin("bea");
        expect(all.cart.read()).toEqual(START);
        await settle(30);
        await onLogin("ada");
        expect(all.cart.read()).toMatchObject({ notes: ["ada's"] });
        all.stop();
      });

      it("waits for the login", async () => {
        save("app:prefs", { theme: "nobody's" });
        save("app:prefs:ada", { theme: "ada's" });
        const all = app();
        const { onLogin, saved: api } = run(
          example("skipHydration").replace(
            // What this one line means for the other stores is in the table.
            'prefs.setState(() => ({ theme: "light" }));',
            "emptyPrefs();",
          ),
          all.scope,
          ["onLogin", "saved"],
        );
        await settle(10);
        expect(api.hasHydrated()).toBe(false);
        expect(all.prefs.read()).toEqual(START);
        await onLogin("ada");
        expect(all.prefs.read()).toMatchObject({ theme: "ada's" });
        all.stop();
      });

      it("keeps a guest's cart, but not for the next guest", async () => {
        const { cart, logout, onLogin, savedCart, scope, stop } = await start();
        cart.change({ notes: ["the guest's"] });
        await settle(30);
        expect(saved("app:cart")!.notes).toEqual(["the guest's"]);
        const { onGuestLogin } = run(
          example("function onGuestLogin"),
          { ...scope, savedCart },
          ["onGuestLogin"],
        );
        save("app:cart:ada", { notes: ["ada's"] });
        await onGuestLogin("ada");
        await settle(30);
        const both = ["ada's", "the guest's"];
        expect(cart.read()).toMatchObject({ notes: both });
        expect(saved("app:cart:ada")!.notes).toEqual(both);
        expect(saved("app:cart")).toBeUndefined();
        await logout();
        expect(cart.read()).toEqual(START);
        await onLogin("bea");
        await settle(30);
        expect(text()).not.toContain("the guest's");
        stop();
      });

      it("keeps a guest's entry when the user's can't be saved", async () => {
        const { cart, savedCart, scope, stop } = await start(() => ({
          getItem: (name) => backend().getItem(name),
          removeItem: (name) => backend().removeItem(name),
          setItem: (name, raw) => {
            if (name === "app:cart:ada") throw new Error("full");
            return backend().setItem(name, raw);
          },
        }));
        cart.change({ notes: ["the guest's"] });
        await settle(30);
        const { onGuestLogin } = run(
          example("function onGuestLogin"),
          { ...scope, savedCart },
          ["onGuestLogin"],
        );
        await onGuestLogin("ada");
        await settle(30);
        expect(saved("app:cart")!.notes).toEqual(["the guest's"]);
        stop();
      });
    },
  );
});
