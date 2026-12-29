import { proxy } from "valtio/vanilla";
import { afterEach, expect, it, vi } from "vitest";

import { persistProxy } from "../src/adapters/sources/valtio";
import type { InspectHub } from "../src/core/persist-core";

const KEY = Symbol.for("@stainless-code/persist/inspect/1");

afterEach(() => {
  vi.unstubAllEnvs();
  localStorage.clear();
});

// The panel edits a store through its source, as a load does.
it("saves what the devtools panel changes in a Valtio store", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const state = proxy({ theme: "light" });
  const saved = persistProxy(state, { name: "shop" });
  await saved.flush();
  const { stores } = (globalThis as { [key: symbol]: any })[KEY] as InspectHub;
  const [store] = [...stores].map((ref) => ref.deref()!);
  store!.source.setState((all: object) => ({ ...all, theme: "dark" }));
  expect(state.theme).toBe("dark");
  await vi.waitFor(() =>
    expect(localStorage.getItem("shop")).toContain('"dark"'),
  );
  expect(saved.getSaveStatus()).toBe("saved");
  saved.destroy();
});
