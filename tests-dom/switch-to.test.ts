import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import type { PersistOptions } from "../src/core/persist-core";
import { fresh, save, saved, settle, START, STORES } from "./stores";
import type { Prefs, Slice } from "./stores";

let stop: (() => void)[] = [];
beforeEach(() => localStorage.clear());
afterEach(() => {
  for (const end of stop) end();
  stop = [];
});

describe.each(Object.entries(STORES))("the next user in %s", (_, make) => {
  const open = async (
    options: Partial<PersistOptions<Prefs, Slice>> = {},
    name = "a",
  ) => {
    const store = make();
    const api = store.persist({
      name,
      partialize: ({ secret: _, ...rest }) => rest,
      ...options,
    });
    stop.push(() => api.destroy());
    await settle();
    return { ...store, api };
  };
  const typed: Partial<Prefs> = {
    theme: "dark",
    notes: ["by a"],
    secret: "of a",
    editor: { size: 8 },
  };

  it("with nothing saved starts from the start", async () => {
    const { api, change, read, reset } = await open();
    change(typed);
    await settle();
    await api.switchTo("b", reset);
    expect(read()).toEqual(START);
    await settle();
    expect(read()).toEqual(START);
    expect(saved("b")).toBeUndefined();
    expect(saved("a")).toMatchObject({ theme: "dark", notes: ["by a"] });

    change({ theme: "blue" });
    await settle();
    expect(saved("b")).toEqual({
      theme: "blue",
      notes: [],
      editor: { size: 2 },
    });
    expect(saved("a")).toMatchObject({ theme: "dark", notes: ["by a"] });
  });

  it("with a part saved gets that part, and nothing of the last one", async () => {
    save("b", { theme: "blue" });
    const { api, change, read, reset } = await open();
    change(typed);
    await api.switchTo("b", reset);
    expect(read()).toEqual({ ...START, theme: "blue" });
  });

  it("saves nothing over an entry that can’t be read", async () => {
    save("b", { theme: "blue" });
    const errors: unknown[] = [];
    const { api, change, read, reset } = await open({
      migrate: () => {
        throw new Error("broken");
      },
      onError: (error) => errors.push(error),
      version: 0,
    });
    localStorage.setItem("b", '{"state":{"theme":"blue"},"version":7}');
    const raw = localStorage.getItem("b");
    change(typed);
    await api.switchTo("b", reset);
    await settle();
    expect(errors).toHaveLength(1);
    expect(read()).toEqual(START);
    expect(localStorage.getItem("b")).toBe(raw);
  });

  it("finds everything again when they come back", async () => {
    const { api, change, read, reset } = await open();
    change(typed);
    await api.switchTo("b", reset);
    change({ notes: ["by b"] });
    await api.switchTo("a", reset);
    expect(read()).toEqual({ ...START, ...typed, secret: "" });
    await api.switchTo("b", reset);
    expect(read()).toEqual({ ...START, notes: ["by b"] });
    await api.switchTo("c", reset);
    expect(read()).toEqual(START);
  });

  it("leaves the last change to the one who made it", async () => {
    const { api, change, read, reset } = await open({ throttleMs: 20 });
    change({ notes: ["by a"] });
    await api.switchTo("b", reset);
    expect(saved("a")?.notes).toEqual(["by a"]);
    await settle(40);
    expect(saved("b")).toBeUndefined();
    expect(read()).toEqual(START);
  });

  it("leaves a change right before the call to the last one, and one right after to nobody", async () => {
    const { api, change, read, reset } = await open();
    change({ notes: ["by a"] });
    const switched = api.switchTo("b", reset);
    change({ notes: ["by nobody"] });
    await switched;
    await settle();
    expect(saved("a")?.notes).toEqual(["by a"]);
    expect(saved("b")).toBeUndefined();
    expect(read()).toEqual(START);
  });

  it("starts from the start when the last one’s state was loaded", async () => {
    save("a", { theme: "dark", notes: ["by a"] });
    const { api, read, reset } = await open();
    expect(read()).toMatchObject({ notes: ["by a"] });
    await api.switchTo("b", reset);
    await settle();
    expect(read()).toEqual(START);
    expect(saved("b")).toBeUndefined();
  });
});

it("warns during development when `reset` has left the last user’s state", async () => {
  vi.stubEnv("NODE_ENV", "development");
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const store = createStore(() => fresh());
  const api = persistZustand(store, { name: "a" });
  stop.push(() => api.destroy());
  await settle();
  const reset = () => store.setState(store.getInitialState(), true);
  // Nobody has changed anything: that is how a guest logs in.
  await api.switchTo("b", reset);
  store.setState({ theme: "dark" });
  await api.switchTo("c", reset);
  expect(warn).not.toHaveBeenCalled();
  store.setState({ theme: "dark" });
  await api.switchTo("d", () => {});
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn.mock.calls[0]![0]).toContain("didn't change the state");
  vi.unstubAllEnvs();
});
