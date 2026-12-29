import { proxy, ref } from "valtio/vanilla";
import { expect, it } from "vitest";

import { persistProxy } from "../src/adapters/sources/valtio";
import type { PersistOptions } from "../src/core/persist-core";

const settle = () => new Promise((resolve) => setTimeout(resolve, 5));

// With the real library: a snapshot is read-only, and it must not end up in the proxy.
it("leaves the state changeable after something was loaded", async () => {
  localStorage.setItem("shop", '{"state":{"theme":"dark"},"version":0}');
  const state = proxy({ theme: "light", cart: { items: [{ count: 1 }] } });
  const { cart } = state;
  const saved = persistProxy(state, {
    name: "shop",
    partialize: ({ theme }) => ({ theme }),
  });
  await settle();
  expect(state.theme).toBe("dark");
  expect(state.cart).toBe(cart);
  state.cart.items[0]!.count = 2;
  expect(state.cart.items[0]!.count).toBe(2);
  saved.destroy();
});

it("takes a state with parts of a snapshot in it", async () => {
  const state = proxy({ items: [{ count: 1 }, { count: 1 }] });
  const saved = persistProxy(state, {
    name: "list",
    merge: (persisted, { items: [first, ...rest] }) => ({
      items: [{ ...first!, ...(persisted as object) }, ...rest],
    }),
    partialize: ({ items }) => ({ count: items[0]!.count }),
  });
  await settle();
  localStorage.setItem("list", '{"state":{"count":9},"version":0}');
  await saved.rehydrate();
  expect(state.items[0]!.count).toBe(9);
  state.items[1]!.count = 5;
  expect(state.items[1]!.count).toBe(5);
  saved.destroy();
});

/** Load `{ "count": 2 }` into a state, with a `merge` of the test. */
const load = async <T extends object>(
  state: T,
  merge: PersistOptions<T>["merge"],
) => {
  localStorage.setItem("part", '{"state":{"count":2},"version":0}');
  const live = proxy(state) as T;
  // JSON would write a shared part once for each way to it.
  const saved = persistProxy(live, {
    name: "part",
    merge,
    partialize: () => ({ count: 2 }) as never,
  });
  await settle();
  saved.destroy();
  return live;
};

it("keeps parts that are shared, and is quick with many of them", async () => {
  let node: object = { end: true };
  for (let depth = 0; depth < 40; depth++) node = { a: node, b: node };
  const start = performance.now();
  const state = await load(
    { box: { a: node, b: node, mark: "old" } } as {
      box: { a: any; b: any; mark: string };
    },
    (_, now) => ({ box: { ...now.box, mark: "new" } }),
  );
  expect(performance.now() - start).toBeLessThan(1000);
  expect(state.box.mark).toBe("new");
  expect(state.box.a).toBe(state.box.b);
  state.box.a.seen = 1;
  expect(state.box.b.seen).toBe(1);
});

it("keeps a `ref`, also a frozen one", async () => {
  const client = ref(Object.freeze({ id: 1 }));
  const state = await load({ box: { client, mark: "old" } }, (_, now) => ({
    box: { ...now.box, mark: "new" },
  }));
  expect(state.box.mark).toBe("new");
  expect(state.box.client).toBe(client);
});

it("takes symbols and a negative zero", async () => {
  const key = Symbol("count");
  const state = await load(
    { [key]: 0, zero: 0, box: { [key]: 42, mark: "old" } },
    (persisted, now) => ({
      [key]: (persisted as { count: number }).count,
      zero: -0,
      box: { ...now.box, mark: "new" },
    }),
  );
  expect(state[key]).toBe(2);
  expect(state.zero).toBe(-0);
  expect(state.box).toMatchObject({ [key]: 42, mark: "new" });
});

it("saves nothing after a load, so that `maxAge` counts from the last change", async () => {
  const raw = '{"state":{"theme":"dark"},"version":0,"timestamp":1}';
  localStorage.setItem("mine", raw);
  const state = proxy({ theme: "light" });
  const saved = persistProxy(state, { name: "mine" });
  await settle();
  expect(state.theme).toBe("dark");
  expect(localStorage.getItem("mine")).toBe(raw);
  state.theme = "light";
  await saved.rehydrate();
  await settle();
  localStorage.setItem("mine", raw);
  await saved.rehydrate();
  await settle();
  expect(localStorage.getItem("mine")).toBe(raw);
  state.theme = "blue";
  await settle();
  expect(localStorage.getItem("mine")).toContain("blue");
  saved.destroy();
});

it("saves a change that comes in the moment before a load", async () => {
  localStorage.setItem("mine", '{"state":{"theme":"dark"},"version":0}');
  const state = proxy({ theme: "light", notes: [] as string[] });
  const saved = persistProxy(state, { name: "mine" });
  await settle();
  void saved.rehydrate();
  for (let tick = 0; tick < 8; tick++) {
    state.notes.push(String(tick));
    await Promise.resolve();
  }
  await settle();
  expect(JSON.parse(localStorage.getItem("mine")!).state.notes).toEqual([
    ..."01234567",
  ]);
  saved.destroy();
});
