import { readFileSync } from "node:fs";
import { join } from "node:path";

import { proxy } from "valtio/vanilla";
import { afterEach, describe, expect, it } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistProxy } from "../src/adapters/sources/valtio";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import { createStorage, jsonCodec } from "../src/core";
import type { PersistApi, PersistOptions } from "../src/core";

// Runs the code of the guide, word for word, in two tabs that share a storage.

const guide = readFileSync(
  join(import.meta.dirname, "../apps/docs/content/guides/several-tabs.mdx"),
  "utf8",
);
const example = (text: string): string => {
  const found = [...guide.matchAll(/^```ts\n([^]*?)^```$/gm)]
    .map(([, block]) => block!)
    .filter((block) => block.includes(text));
  expect(found).toHaveLength(1);
  return found[0]!;
};

interface State {
  draft: string;
  messages: string[];
}
type Options = PersistOptions<any, any>;
interface Handle {
  read: () => State;
  set: (fields: Partial<State>) => void;
  persist: (options: Options) => PersistApi<any, any>;
}
const empty = (): State => ({ draft: "", messages: [] });

const STORES: Record<string, () => Handle> = {
  Zustand: () => {
    const store = createStore(empty);
    return {
      read: store.getState,
      set: (fields) => store.setState(fields),
      persist: (options) => persistZustand(store, options),
    };
  },
  // Tells its changes a moment later.
  Valtio: () => {
    const state = proxy(empty());
    return {
      read: () => state,
      set: (fields) => void Object.assign(state, fields),
      persist: (options) => persistProxy(state, options),
    };
  },
};

const settle = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));
const opened: PersistApi<any, any>[] = [];
afterEach(() => {
  for (const api of opened.splice(0)) api.destroy();
});

/** `answer` is how long the storage takes, as with IndexedDB. */
const openTabs = async (
  make: () => Handle,
  code: string,
  answer?: number,
  disk = new Map<string, string>(),
) => {
  const windows: EventTarget[] = [];
  const open = async () => {
    const window = new EventTarget();
    const document = new EventTarget();
    windows.push(window);
    const later = <T>(work: () => T): T | Promise<T> =>
      answer === undefined ? work() : settle(answer).then(work);
    const tell = (key: string) =>
      setTimeout(() => {
        for (const other of windows) {
          if (other === window) continue;
          const event = { key, newValue: "1", storageArea: null };
          other.dispatchEvent(Object.assign(new Event("storage"), event));
        }
      }, 1);
    const storage = createStorage<any>(
      () => ({
        getItem: (name) => later(() => disk.get(name) ?? null),
        setItem: (name, raw) =>
          later(() => {
            disk.set(name, raw);
            tell(name);
          }),
        removeItem: (name) => later(() => void disk.delete(name)),
      }),
      jsonCodec(),
    )!;
    const store = make();
    const mine: PersistApi<any, any>[] = [];
    const persistStore = (_: Handle, options: Options) => {
      const api = store.persist({
        ...options,
        crossTabEventTarget: window as never,
      });
      opened.push(api);
      mine.push(api);
      return api;
    };
    const scope = { store, storage, persistStore, window, document };
    new Function(...Object.keys(scope), code)(...Object.values(scope));
    await Promise.all(mine.map((api) => api.flush()));
    return { ...store, window, document };
  };
  return [await open(), await open()] as const;
};

const until = async (isDone: () => boolean) => {
  const end = Date.now() + 1000;
  while (!isDone() && Date.now() < end) await settle(1);
};

describe.each(Object.keys(STORES))("the guide with %s", (name) => {
  describe.each([undefined, 2])("in a storage that takes %s ms", (answer) => {
    it.each([
      ["another tab", "document", "visibilitychange"],
      ["another window", "window", "blur"],
    ] as const)(
      "loses nothing when somebody goes on in %s",
      async (_, target, event) => {
        // The timer never saves here, so whatever arrives was saved by the guide's lines.
        const [one, two] = await openTabs(
          STORES[name]!,
          `const saved = persistStore(store, { name: "app", storage, crossTab: true, throttleMs: 60_000 });
          ${example("saved.flush()")}`,
          answer,
        );
        let typed = "";
        for (const [tab, other] of [
          [one, two],
          [two, one],
          [one, two],
        ] as const) {
          for (const key of "abc") {
            typed += key;
            tab.set({ draft: tab.read().draft + key });
            await settle(1);
          }
          tab[target].dispatchEvent(new Event(event));
          await until(() => other.read().draft === typed);
          expect(other.read().draft).toBe(typed);
          expect(tab.read().draft).toBe(typed);
        }
      },
    );

    it("keeps what somebody types while the other tab gets messages", async () => {
      const [one, two] = await openTabs(
        STORES[name]!,
        example('name: "app:draft"').replace("1000", "30"),
        answer,
        // As in an app that is in use. While a part has no entry, or one without a time, a
        // tab saves it once, also if it changes only the other one.
        new Map([
          ["app:draft", '{"state":{"draft":""},"version":0,"timestamp":1}'],
          [
            "app:messages",
            '{"state":{"messages":[]},"version":0,"timestamp":1}',
          ],
        ]),
      );
      let typed = "";
      const messages: string[] = [];
      const tabs = [one, two];
      const type = (key: string) => {
        typed += key;
        one.set({ draft: one.read().draft + key });
      };
      const receive = (message: string) => {
        messages.push(message);
        two.set({ messages: [...two.read().messages, message] });
      };
      const isTheSame = () =>
        tabs.every(
          ({ read }) =>
            read().draft === typed &&
            read().messages.join() === messages.join(),
        );
      for (let i = 0; i < 24; i++) {
        type(`${i % 10}`);
        if (i % 5 === 0) receive(`message ${i}`);
        await settle(8);
      }
      await until(isTheSame);
      for (const { read } of tabs) {
        expect(read().draft).toBe(typed);
        expect([...read().messages]).toEqual(messages);
      }
    });
  });
});
