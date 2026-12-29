import { proxy } from "valtio/vanilla";
import { expect, it } from "vitest";

import { persistProxy } from "../src/adapters/sources/valtio";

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
