import { readFileSync } from "node:fs";
import { join } from "node:path";

import { Store } from "@tanstack/store";
import ts from "typescript";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createStore } from "zustand/vanilla";

import { persistStore as persistTanStack } from "../src/adapters/sources/tanstack-store";
import { persistStore as persistZustand } from "../src/adapters/sources/zustand";
import { createStorage, jsonCodec } from "../src/core";
import type { PersistApi, PersistOptions } from "../src/core";
import { until } from "../src/testing/until";

// Runs "A list that both tabs change" of the guide "Several tabs", word for word, in two tabs.

const guide = readFileSync(
  join(import.meta.dirname, "../apps/docs/content/guides/several-tabs.mdx"),
  "utf8",
);
const [code, ...others] = [...guide.matchAll(/^```ts\n([^]*?)^```$/gm)]
  .map(([, block]) => block!)
  .filter((block) => block.includes("function newest("));
const { outputText } = ts.transpileModule(code!, {
  compilerOptions: { target: ts.ScriptTarget.ESNext },
});

type Drafts = Record<string, { text?: string; at?: number }>;
interface State {
  drafts: Drafts;
  isOpen: boolean;
}
type Options = PersistOptions<any, any>;
const empty = (): State => ({ drafts: {}, isOpen: false });
const STORES = {
  Zustand: () => {
    const store = createStore(empty);
    const persist = (options: Options) => persistZustand(store, options);
    return { store, read: store.getState, persist };
  },
  "TanStack Store": () => {
    const store = new Store(empty());
    const persist = (options: Options) => persistTanStack(store, options);
    return { store, read: () => store.state, persist };
  },
};

const settle = (ms = 0) => new Promise((resolve) => setTimeout(resolve, ms));
const ends: (() => void)[] = [];
afterEach(() => {
  vi.restoreAllMocks();
  for (const end of ends.splice(0)) end();
});

interface Tab {
  saved: PersistApi<any, any>;
  setDraft: (id: string, text?: string) => void;
  read: () => State;
  /** What this tab shows. */
  texts: () => Record<string, string>;
}
const textsOf = (drafts: Drafts) =>
  Object.fromEntries(
    Object.entries(drafts).flatMap(([id, { text }]) =>
      text === undefined ? [] : [[id, text]],
    ),
  ) as Record<string, string>;

/** `answer` is how long the storage takes, as with IndexedDB. */
const createBrowser = (
  make: (typeof STORES)[keyof typeof STORES],
  answer?: number,
) => {
  const disk = new Map<string, string>();
  const windows: EventTarget[] = [];
  let writes = 0;
  const entry = () => JSON.parse(disk.get("app:drafts") ?? "null");
  const open = async (options: Partial<Options> = {}): Promise<Tab> => {
    const window = new EventTarget();
    windows.push(window);
    const later = <T>(work: () => T): T | Promise<T> =>
      answer === undefined ? work() : settle(answer).then(work);
    const { store, read, persist } = make();
    const storage = {
      getItem: (name: string) => later(() => disk.get(name) ?? null),
      setItem: (name: string, raw: string) =>
        later(() => {
          writes++;
          disk.set(name, raw);
          setTimeout(() => {
            for (const other of windows) {
              if (other === window) continue;
              const event = { key: name, newValue: raw, storageArea: null };
              other.dispatchEvent(Object.assign(new Event("storage"), event));
            }
          });
        }),
      removeItem: (name: string) => later(() => void disk.delete(name)),
    };
    const scope = {
      store,
      localStorage: storage,
      createJSONStorage: (get: () => typeof storage) =>
        createStorage(get, jsonCodec()),
      persistStore: (_: unknown, given: Options) =>
        persist({
          ...given,
          ...options,
          crossTabEventTarget: window as never,
        }),
    };
    const { saved, setDraft } = new Function(
      ...Object.keys(scope),
      `${outputText.replaceAll(/^export /gm, "")}\nreturn { saved, setDraft };`,
    )(...Object.values(scope));
    ends.push(saved.destroy);
    await saved.flush();
    return { saved, setDraft, read, texts: () => textsOf(read().drafts) };
  };
  return {
    open,
    disk,
    entry,
    writes: () => writes,
    /** Both tabs and the storage have this, and nothing goes on. */
    async agree(tabs: Tab[], expected: Record<string, string>) {
      const all = () => [
        ...tabs.map((tab) => tab.texts()),
        textsOf(entry()?.state.drafts ?? {}),
      ];
      const text = (value: object) =>
        JSON.stringify(
          Object.entries(value).toSorted(([a], [b]) => (a < b ? -1 : 1)),
        );
      await until(() => all().every((it) => text(it) === text(expected))).catch(
        () => {},
      );
      expect(all()).toEqual(all().map(() => expected));
      const before = writes;
      await settle(80);
      expect(writes).toBe(before);
      expect(all()).toEqual(all().map(() => expected));
    },
  };
};

it("is one example", () => expect(others).toEqual([]));

describe.each(Object.entries(STORES))("the guide with %s", (_, make) => {
  for (const answer of [undefined, 3])
    for (const throttleMs of [undefined, 30])
      describe(`in a storage that answers ${answer ? "later" : "at once"}, with \`throttleMs\` ${throttleMs}`, () => {
        const start = async () => {
          const browser = createBrowser(make, answer);
          const one = await browser.open({ throttleMs });
          const two = await browser.open({ throttleMs });
          return { ...browser, one, two, both: [one, two] };
        };

        it("keeps what both have written, also when one of them waits", async () => {
          const { agree, both, one, two } = await start();
          one.setDraft("ada", "Hi Ada");
          two.setDraft("bea", "Hi Bea");
          await agree(both, { ada: "Hi Ada", bea: "Hi Bea" });
          one.setDraft("ada", "Hi Ada!");
          await settle(5);
          two.setDraft("bea", "Hi Bea!");
          await agree(both, { ada: "Hi Ada!", bea: "Hi Bea!" });
        });

        it("takes the later change of the same draft, in both", async () => {
          const { agree, both, one, two } = await start();
          one.setDraft("ada", "from one");
          await settle(3);
          two.setDraft("ada", "from two");
          await agree(both, { ada: "from two" });
          one.setDraft("ada", "from one again");
          await agree(both, { ada: "from one again" });
        });

        it("doesn’t bring back what the other tab has removed", async () => {
          const { agree, both, one, open, two } = await start();
          one.setDraft("ada", "Hi Ada");
          one.setDraft("bea", "Hi Bea");
          await agree(both, { ada: "Hi Ada", bea: "Hi Bea" });
          two.setDraft("cy", "Hi Cy");
          one.setDraft("ada");
          await agree(both, { bea: "Hi Bea", cy: "Hi Cy" });
          two.setDraft("cy", "Hi Cy!");
          await agree(both, { bea: "Hi Bea", cy: "Hi Cy!" });
          // Nor after a reload.
          const next = await open({ throttleMs });
          expect(next.texts()).toEqual({ bea: "Hi Bea", cy: "Hi Cy!" });
          // Somebody who writes there after that wants it.
          two.setDraft("ada", "Once more");
          await agree([...both, next], {
            ada: "Once more",
            bea: "Hi Bea",
            cy: "Hi Cy!",
          });
        });

        it("loses no letter when somebody writes in both at a time", async () => {
          const { agree, both, one, two } = await start();
          const write = async (tab: Tab, id: string, pause: number) => {
            for (const letter of "abcdefghijkl") {
              tab.setDraft(id, (tab.texts()[id] ?? "") + letter);
              await settle(pause);
            }
          };
          await Promise.all([write(one, "ada", 7), write(two, "bea", 11)]);
          await agree(both, { ada: "abcdefghijkl", bea: "abcdefghijkl" });
        });

        it("leaves what a newer version of the app has saved", async () => {
          const { entry, one, open, two } = await start();
          one.setDraft("ada", "Hi Ada");
          await one.saved.flush();
          await until(() => two.texts().ada === "Hi Ada");
          let count = 0;
          two.saved.setOptions({ onOutdated: () => void count++ });
          one.saved.destroy();
          const next = await open({
            throttleMs,
            version: 1,
            migrate: (old) => old,
          });
          next.setDraft("bea", "of the newer version");
          await next.saved.flush();
          await until(() => count === 1);
          const text = JSON.stringify(entry());
          two.setDraft("cy", "of the old one");
          expect(await two.saved.flush()).toBe(false);
          await settle(50);
          expect(JSON.stringify(entry())).toBe(text);
          expect(entry().version).toBe(1);
        });
      });

  it("saves a draft again that the other tab has saved over", async () => {
    const { agree, disk, entry, open } = createBrowser(make);
    const [one, two] = [await open(), await open()];
    one.setDraft("ada", "Hi Ada");
    // As if both had saved in the same moment: the entry is the one without Ada.
    const { state, ...rest } = entry();
    expect(textsOf(state.drafts)).toEqual({ ada: "Hi Ada" });
    const drafts = { bea: { text: "Hi Bea", at: Date.now() } };
    const other = { ...rest, state: { ...state, drafts } };
    other.timestamp++;
    disk.set("app:drafts", JSON.stringify(other));
    await Promise.all([one.saved.rehydrate(), two.saved.rehydrate()]);
    await agree([one, two], { ada: "Hi Ada", bea: "Hi Bea" });
  });

  it("takes a change also when the clock of the device goes back", async () => {
    const { agree, open } = createBrowser(make);
    const [one, two] = [await open(), await open()];
    one.setDraft("ada", "before");
    await agree([one, two], { ada: "before" });
    const now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now - 3_600_000);
    two.setDraft("ada", "after");
    await agree([one, two], { ada: "after" });
  });

  it("starts with drafts that have no time yet", async () => {
    const { agree, disk, open } = createBrowser(make);
    const drafts = { ada: { text: "old" }, bea: { text: "old, too" } };
    disk.set(
      "app:drafts",
      JSON.stringify({ state: { ...empty(), drafts }, version: 0 }),
    );
    const [one, two] = [await open(), await open()];
    expect(two.texts()).toEqual({ ada: "old", bea: "old, too" });
    one.setDraft("ada", "new");
    await agree([one, two], { ada: "new", bea: "old, too" });
  });
});
