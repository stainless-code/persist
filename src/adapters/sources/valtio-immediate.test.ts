import { beforeEach, describe, expect, it } from "bun:test";

import { proxy } from "valtio/vanilla";

import { createJSONStorage } from "../../core/persist-core";
import { MemoryStorage } from "../../testing/memory-storage";
import { waitForHydration } from "../../testing/wait-for-hydration";
import { persistProxy } from "./valtio";

const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

describe("persistProxy timing (real valtio)", () => {
  let memory: MemoryStorage;

  beforeEach(() => {
    memory = new MemoryStorage();
  });

  it("a change then clearStorage() leaves nothing saved", async () => {
    const state = proxy({ count: 0 });
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    const saved = persistProxy(state, {
      name: "clear-right-after",
      storage: jsonStorage,
    });
    await waitForHydration(saved.hasHydrated);

    state.count = 5;
    saved.clearStorage();
    await tick();

    expect(await jsonStorage.getItem("clear-right-after")).toBeNull();
  });

  it("a change then destroy() still saves the change", async () => {
    const state = proxy({ count: 0 });
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    const saved = persistProxy(state, {
      name: "destroy-right-after",
      storage: jsonStorage,
    });
    await waitForHydration(saved.hasHydrated);

    state.count = 7;
    saved.destroy();
    await tick();

    expect(
      (await jsonStorage.getItem("destroy-right-after"))?.state.count,
    ).toBe(7);
  });

  it("clearStorage() in onFinishHydration keeps the old entry gone", async () => {
    const jsonStorage = createJSONStorage<{ count: number }>(() => memory)!;
    await jsonStorage.setItem("clear-on-finish", {
      state: { count: 9 },
      version: 0,
    });
    const state = proxy({ count: 0 });
    const saved = persistProxy(state, {
      name: "clear-on-finish",
      storage: jsonStorage,
    });
    saved.onFinishHydration(() => {
      saved.clearStorage();
    });
    await waitForHydration(saved.hasHydrated);
    await tick();

    expect(await jsonStorage.getItem("clear-on-finish")).toBeNull();
  });
});
