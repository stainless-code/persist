/** The state of this page, saved with Persist itself. Nothing is written before you change it. */
import {
  createStorage,
  jsonCodec,
  persistSource,
  toHydrationSignal,
} from "@stainless-code/persist";
import type { StateStorage } from "@stainless-code/persist";
import { idbStateStorage } from "@stainless-code/persist/backends/idb";
import { createBroadcastCrossTab } from "@stainless-code/persist/transport/crosstab";
import { createStore } from "idb-keyval";

export interface Saved {
  note: string;
  reloads: number;
}

export const FIRST: Saved = { note: "Still here", reloads: 0 };
/** So that the whole text has a place on the drum. */
export const LONGEST_NOTE = 32;

const NAME = "drum";

/** What Persist would write now, for a page on which nothing is saved. */
export const encode = (state: Saved, timestamp: number): string =>
  jsonCodec<Saved>().encode({ state, version: 0, timestamp });

/** `onRaw` gets the text exactly as it is in IndexedDB, or null when there is none. */
export const createMemory = (onRaw: (raw: string | null) => void) => {
  let state = FIRST;
  const listeners = new Set<() => void>();
  const source = {
    getState: () => state,
    setState(update: (before: Saved) => Saved) {
      state = update(state);
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return { unsubscribe: () => void listeners.delete(listener) };
    },
  };

  const database = idbStateStorage(createStore("persist-home", "state"));
  let writing: Promise<void> = Promise.resolve();
  const backend: StateStorage = {
    async getItem(name) {
      const raw = await database.getItem(name);
      onRaw(raw);
      return raw;
    },
    setItem(name, raw) {
      writing = Promise.resolve(database.setItem(name, raw)).then(() =>
        onRaw(raw),
      );
      return writing;
    },
    removeItem(name) {
      writing = Promise.resolve(database.removeItem(name)).then(() =>
        onRaw(null),
      );
      return writing;
    },
  };

  const storage = createStorage<Saved>(() => backend, jsonCodec())!;
  const tabs = createBroadcastCrossTab<Saved>({ channelName: "persist-home" });
  /** Here, or in another tab. */
  const forget = () => {
    state = FIRST;
    onRaw(null);
  };
  const persist = persistSource(source, {
    name: NAME,
    storage: tabs?.wrap(storage) ?? storage,
    onError: () => onRaw(null),
    onCrossTabRemove: forget,
    ...(tabs && {
      crossTab: true,
      crossTabEventTarget: tabs.crossTabEventTarget,
    }),
  });

  return {
    signal: toHydrationSignal(persist)!,
    get: () => state,
    set: (next: Partial<Saved>) =>
      source.setState((before) => ({ ...before, ...next })),
    /** After the last write is in the database. */
    settled: () => writing,
    async clear() {
      await persist.clearStorage();
      forget();
    },
    /** Also when another tab changed it. */
    onChange(listener: () => void) {
      persist.onFinishHydration(listener);
    },
    destroy() {
      persist.destroy();
      tabs?.close();
    },
  };
};
