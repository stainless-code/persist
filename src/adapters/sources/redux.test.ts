import { beforeEach, describe, expect, it, spyOn } from "bun:test";

import { combineReducers, configureStore, createSlice } from "@reduxjs/toolkit";
import { createStore } from "redux";
import type { Reducer } from "redux";

import { createJSONStorage } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { MemoryStorage } from "../../testing/memory-storage";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { persistableReducer, persistStore } from "./redux";

interface CountState {
  count: number;
}

const increment = { type: "INCREMENT" as const };

const countReducer: Reducer<CountState> = (state = { count: 0 }, action) => {
  if (action.type === "INCREMENT") {
    return { count: state.count + 1 };
  }
  return state;
};

describe("persistStore", () => {
  let memory: MemoryStorage;

  beforeEach(() => {
    memory = new MemoryStorage();
  });

  it("round-trips through persistSource (createStore)", async () => {
    const jsonStorage = createJSONStorage<CountState>(() => memory)!;
    await jsonStorage.setItem("count-store", {
      state: { count: 7 },
      version: 0,
    });

    const store = createStore(persistableReducer(countReducer));
    const persist = persistStore(store, {
      name: "count-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.getState().count).toBe(7);

    store.dispatch(increment);
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("count-store");
    expect(stored?.state.count).toBe(8);

    const freshStore = createStore(persistableReducer(countReducer));
    const rehydrate = persistStore(freshStore, {
      name: "count-store",
      storage: jsonStorage,
    });
    await waitForHydration(rehydrate.hasHydrated);
    expect(freshStore.getState().count).toBe(8);
  });

  it("round-trips through persistSource (RTK configureStore)", async () => {
    const jsonStorage = createJSONStorage<CountState>(() => memory)!;
    await jsonStorage.setItem("rtk-store", {
      state: { count: 3 },
      version: 0,
    });

    const store = configureStore({
      reducer: persistableReducer(countReducer),
    });
    const persist = persistStore(store, {
      name: "rtk-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.getState().count).toBe(3);

    store.dispatch(increment);
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("rtk-store");
    expect(stored?.state.count).toBe(4);
  });

  it("round-trips with RTK combineReducers under persistableReducer", async () => {
    interface Root {
      count: CountState;
    }
    const rootReducer = combineReducers({ count: countReducer });
    const jsonStorage = createJSONStorage<Root>(() => memory)!;
    await jsonStorage.setItem("combined-store", {
      state: { count: { count: 9 } },
      version: 0,
    });

    const store = configureStore({
      reducer: persistableReducer(rootReducer),
    });
    const persist = persistStore(store, {
      name: "combined-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.getState().count.count).toBe(9);

    store.dispatch({ type: "INCREMENT" });
    await new Promise((resolve) => queueMicrotask(resolve));
    const stored = await jsonStorage.getItem("combined-store");
    expect(stored?.state.count.count).toBe(10);
  });

  it("round-trips with RTK createSlice under root persistableReducer", async () => {
    const countSlice = createSlice({
      name: "count",
      initialState: { count: 0 },
      reducers: {
        increment(state) {
          state.count += 1;
        },
      },
    });
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("slice-store", {
      state: { count: 5 },
      version: 0,
    });

    const store = configureStore({
      reducer: persistableReducer(countSlice.reducer),
    });
    const persist = persistStore(store, {
      name: "slice-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.getState().count).toBe(5);

    store.dispatch(countSlice.actions.increment());
    await new Promise((resolve) => queueMicrotask(resolve));
    const stored = await jsonStorage.getItem("slice-store");
    expect(stored?.state.count).toBe(6);
  });

  it("per-slice persistableReducer corrupts hydrate payload shape", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    interface Root {
      count: CountState;
    }
    const jsonStorage = createJSONStorage<Root>(() => memory)!;
    await jsonStorage.setItem("bad-wrap-store", {
      state: { count: { count: 7 } },
      version: 0,
    });

    const store = configureStore({
      // Wrong: wrap a leaf, not the root — PERSIST_SET payload is the root.
      reducer: combineReducers({
        count: persistableReducer(countReducer),
      }),
    });
    const persist = persistStore(store, {
      name: "bad-wrap-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    const nested = store.getState().count as unknown as {
      count: { count: number };
    };
    expect(nested.count.count).toBe(7);
    warn.mockRestore();
  });

  it("subscribe writes on state change after hydrate", async () => {
    const jsonStorage = createJSONStorage<CountState>(() => memory)!;
    const store = createStore(persistableReducer(countReducer));
    const persist = persistStore(store, {
      name: "subscribe-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);

    store.dispatch(increment);
    await new Promise((resolve) => queueMicrotask(resolve));

    const stored = await jsonStorage.getItem("subscribe-store");
    expect(stored?.state.count).toBe(1);
  });

  it("without persistableReducer, hydrate does not apply and warns in DEV", async () => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const jsonStorage = createJSONStorage<CountState>(() => memory)!;
    await jsonStorage.setItem("noop-store", {
      state: { count: 7 },
      version: 0,
    });

    const store = createStore(countReducer);
    const persist = persistStore(store, {
      name: "noop-store",
      storage: jsonStorage,
    });

    await waitForHydration(persist.hasHydrated);
    expect(store.getState().count).toBe(0);
    expect(
      warn.mock.calls.some((args) =>
        String(args[0]).includes("persistableReducer"),
      ),
    ).toBe(true);
    warn.mockRestore();
  });

  /** How often it warns when `saved` is loaded over `start`. */
  const warnings = async (
    start: unknown,
    saved: unknown,
    isWrapped: boolean,
  ) => {
    const warn = spyOn(console, "warn").mockImplementation(() => {});
    const storage = createJSONStorage<any>(() => memory)!;
    await storage.setItem("warn-store", { state: saved, version: 0 });
    const reducer = (state: unknown = start) => state;
    const store = createStore(
      isWrapped ? persistableReducer(reducer) : reducer,
    );
    const persist = persistStore(store, { name: "warn-store", storage });
    await waitForHydration(persist.hasHydrated);
    persist.destroy();
    const { length } = warn.mock.calls;
    warn.mockRestore();
    return length;
  };

  const loads: [string, unknown, unknown][] = [
    ["0 over 0", 0, 0],
    ["null over an object", { a: 1 }, null],
    ["an equal object", { a: 1 }, { a: 1 }],
    ["an equal list", ["milk"], ["milk"]],
    ["another number", 0, 5],
  ];
  for (const [what, start, saved] of loads)
    it(`doesn’t warn with persistableReducer: ${what}`, async () => {
      expect(await warnings(start, saved, true)).toBe(0);
    });

  for (const [what, start, saved] of loads.slice(2))
    it(`warns without persistableReducer: ${what}`, async () => {
      expect(await warnings(start, saved, false)).toBe(1);
    });
});

describe("redux dependency isolation", () => {
  itImportsOnlyFromCore(new URL("./redux.ts", import.meta.url));
});
