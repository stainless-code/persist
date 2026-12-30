import { act, cleanup, fireEvent, render } from "@testing-library/react";
import * as React from "react";
import { useForm } from "react-hook-form";
import { afterEach, describe, expect, it } from "vitest";
import { createStore, useStore } from "zustand";

import { useHydrated } from "../src/adapters/frameworks/react";
import { persistForm } from "../src/adapters/sources/react-hook-form";
import { persistStore } from "../src/adapters/sources/zustand";
import { createJSONStorage, toHydrationSignal } from "../src/core";
import { until } from "../src/testing/until";

// A read has failed, and the first change reads again. Nobody who types may notice.

afterEach(cleanup);
const pause = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
/** Its first read fails, and the later ones wait for `answer`. */
const createDisk = (state?: object) => {
  const items = new Map<string, string>();
  if (state)
    items.set("app", JSON.stringify({ state, version: 0, timestamp: 1 }));
  const waiting: (() => void)[] = [];
  let reads = 0;
  let isHeld = true;
  return {
    reads: () => reads,
    answer() {
      isHeld = false;
      for (const give of waiting.splice(0)) give();
    },
    saved: () => JSON.parse(items.get("app") ?? "{}").state,
    storage: createJSONStorage<any>(() => ({
      async getItem(name) {
        if (++reads === 1) throw new Error("the read failed");
        if (isHeld) await new Promise<void>((resolve) => waiting.push(resolve));
        return items.get(name) ?? null;
      },
      setItem: async (name, text) => void items.set(name, text),
      removeItem: async (name) => void items.delete(name),
    })),
  };
};

it("keeps the page while the store reads again", async () => {
  const disk = createDisk({ theme: "dark" });
  const store = createStore(() => ({ theme: "light", text: "" }));
  const saved = persistStore(store, {
    name: "app",
    storage: disk.storage,
    partialize: ({ theme }) => ({ theme }),
    onError() {},
  });
  let starts = 0;
  saved.onFinishHydration(() => starts++);
  const signal = toHydrationSignal(saved);
  let mounts = 0;
  const Page = () => {
    React.useEffect(() => void mounts++, []);
    const text = useStore(store, (state) => state.text);
    return (
      <input
        aria-label="text"
        onChange={({ target }) => store.setState({ text: target.value })}
        value={text}
      />
    );
  };
  const App = () => (useHydrated(signal).hydrated ? <Page /> : <p>Loading…</p>);
  const view = render(<App />);
  await act(() => until(() => view.queryByLabelText("text")));
  const input = view.getByLabelText<HTMLInputElement>("text");
  input.focus();
  fireEvent.change(input, { target: { value: "He" } });
  act(() => store.setState({ theme: "red" }));
  await act(() => until(() => disk.reads() === 2));
  // The storage takes its time, and somebody goes on typing.
  expect(view.queryByLabelText("text")).toBe(input);
  fireEvent.change(input, { target: { value: "Hello" } });
  await act(async () => {
    disk.answer();
    await until(() => store.getState().theme === "dark");
    await pause();
  });
  expect(document.activeElement).toBe(input);
  expect(input.value).toBe("Hello");
  expect([mounts, starts]).toEqual([1, 1]);
  saved.destroy();
});

describe("a form whose draft is read again", () => {
  const start = async (draft = { title: "Old title", text: "Old text" }) => {
    const disk = createDisk(draft);
    let saved!: ReturnType<typeof persistForm>;
    const Form = () => {
      const form = useForm({ defaultValues: { title: "", text: "" } });
      React.useEffect(() => {
        saved = persistForm(form, {
          name: "app",
          fields: ["title", "text"],
          storage: disk.storage,
          onError() {},
        }) as never;
        return saved.destroy;
      }, [form]);
      return (
        <form>
          <input {...form.register("title")} aria-label="title" />
          <input {...form.register("text")} aria-label="text" />
        </form>
      );
    };
    const view = render(<Form />);
    await act(() => until(() => saved.hasHydrated()));
    const field = (name: string) => view.getByLabelText<HTMLInputElement>(name);
    const type = (value: string) =>
      fireEvent.change(field("text"), { target: { value } });
    type("N");
    await act(() => until(() => disk.reads() === 2));
    return { disk, view, field, type };
  };

  it.each(["New", ""])("keeps %j, typed meanwhile", async (text) => {
    const { disk, field, type } = await start();
    type(text);
    await act(async () => {
      disk.answer();
      await until(() => disk.saved().text === text);
    });
    expect(field("text").value).toBe(text);
    expect(field("title").value).toBe("Old title");
    expect(disk.saved()).toEqual({ title: "Old title", text });
  });

  it("saves what was pasted when the form is closed right after it", async () => {
    // The change that starts the second read is the only one.
    const { disk, view } = await start();
    view.unmount();
    disk.answer();
    await until(() => disk.saved().text === "N");
    expect(disk.saved()).toEqual({ title: "Old title", text: "N" });
  });

  it("brings the draft back when somebody has written and erased again, and nothing would be left", async () => {
    const { disk, field, type } = await start({ title: "", text: "Old text" });
    type("");
    await act(async () => {
      disk.answer();
      await until(() => field("text").value === "Old text");
    });
    expect(disk.saved()).toEqual({ title: "", text: "Old text" });
  });

  it("saves all of it when the form is closed meanwhile", async () => {
    const { disk, type, view } = await start();
    type("New");
    view.unmount();
    disk.answer();
    await until(() => disk.saved().text === "New");
    expect(disk.saved()).toEqual({ title: "Old title", text: "New" });
  });
});
