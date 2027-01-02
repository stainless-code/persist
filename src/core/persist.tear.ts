import { choice, expect, host, test } from "@anomaly/tear/mbt";
import type { Choice } from "@anomaly/tear/mbt";

import * as persistCore from "./index";

const KEY = "pilot-key";

interface Saved {
  value: number;
}
interface StoreState {
  value: number;
}

type WriteMode = "ok" | "failSync" | "failAsync" | "slow";

type Act =
  | { op: "set"; value: 1 | 2 }
  | { op: "rehydrate" }
  | { op: "clear" }
  | { op: "crossTabChange"; keyMatch: boolean }
  | { op: "crossTabRemove"; keyMatch: boolean }
  | { op: "otherTabWrite"; value: 1 | 2 }
  | { op: "armWrite"; mode: WriteMode }
  | {
      op: "completeRead";
      which: "oldest" | "newest";
      outcome: "ok" | "fail";
      capture: "start" | "current";
    }
  | { op: "completeWrite"; which: "oldest" | "newest" };

interface Snap {
  mem: number;
  disk: number | null;
  hasHydrated: boolean;
  saveStatus: string;
  readPending: number;
  writePending: number;
  errors: number;
}

interface State {
  sawHydrated: boolean;
  mustStayCleared: boolean;
  hits: string[];
}

interface PendingRead {
  started: string | null;
  gen: number;
  clearEpoch: number;
  resolve: (raw: string | null) => void;
  reject: (error: unknown) => void;
}

interface PendingWrite {
  resolve: () => void;
}

interface StateStorageLike {
  getItem: (name: string) => string | null | Promise<string | null>;
  setItem: (name: string, value: string) => void | Promise<void>;
  removeItem: (name: string) => void | Promise<void>;
}

interface CrossTabEvent {
  key: string | null;
  newValue: string | null;
  storageArea: unknown;
}

interface App {
  store: {
    getState: () => StoreState;
    setState: (updater: (prev: StoreState) => StoreState) => void;
  };
  api: {
    hasHydrated: () => boolean;
    getSaveStatus: () => string;
    clearStorage: () => void | Promise<void>;
    rehydrate: () => Promise<void> | void;
    destroy: () => void;
  };
  disk: Map<string, string>;
  pendingReads: PendingRead[];
  pendingWrites: PendingWrite[];
  errors: unknown[];
  writeMode: WriteMode;
  loadGeneration: number;
  clearEpoch: number;
  storageArea: StateStorageLike;
  listeners: Set<(event: CrossTabEvent) => void>;
}

interface ActResult {
  action: Act;
  before: Snap;
  after: Snap;
  stale?: boolean;
}

const encoded = (value: number) =>
  JSON.stringify({ state: { value }, version: 0, timestamp: 1 });

const decode = (raw: string | undefined): number | null => {
  if (raw === undefined) return null;
  try {
    const parsed = JSON.parse(raw) as { state?: { value?: number } };
    return typeof parsed?.state?.value === "number" ? parsed.state.value : null;
  } catch {
    return null;
  }
};

// Let pending microtasks and the 0ms timer in `quietly` run before observing.
const drain = async () => {
  for (let i = 0; i < 16; i++) await Promise.resolve();
  await new Promise<void>((resolve) => setTimeout(resolve, 0));
  for (let i = 0; i < 4; i++) await Promise.resolve();
};

function snapshot(app: App): Snap {
  return {
    mem: app.store.getState().value,
    disk: decode(app.disk.get(KEY)),
    hasHydrated: app.api.hasHydrated(),
    saveStatus: app.api.getSaveStatus(),
    readPending: app.pendingReads.length,
    writePending: app.pendingWrites.length,
    errors: app.errors.length,
  };
}

const persistHost = host<App, Act, ActResult, Snap>({
  open() {
    const disk = new Map<string, string>();
    disk.set(KEY, encoded(1)); // an existing saved entry to hydrate

    let state: StoreState = { value: 0 };
    const subscribers = new Set<() => void>();
    const store: App["store"] = {
      getState: () => state,
      setState: (updater) => {
        state = updater(state);
        for (const listener of subscribers) listener();
      },
    };

    const listeners = new Set<(event: CrossTabEvent) => void>();
    const storageArea: StateStorageLike = {
      getItem(name) {
        const started = disk.get(name) ?? null;
        return new Promise((resolve, reject) => {
          app.pendingReads.push({
            started,
            gen: app.loadGeneration,
            clearEpoch: app.clearEpoch,
            resolve,
            reject,
          });
        });
      },
      setItem(name, value) {
        const mode = app.writeMode;
        app.writeMode = "ok";
        if (mode === "failSync") throw new Error("write failed (sync)");
        if (mode === "failAsync")
          return Promise.reject(new Error("write failed (async)"));
        disk.set(name, value);
        if (mode === "slow") {
          return new Promise<void>((resolve) => {
            app.pendingWrites.push({ resolve });
          });
        }
      },
      removeItem(name) {
        disk.delete(name);
      },
    };

    const target = {
      addEventListener(
        type: "storage",
        listener: (event: CrossTabEvent) => void,
      ) {
        if (type === "storage") listeners.add(listener);
      },
      removeEventListener(
        type: "storage",
        listener: (event: CrossTabEvent) => void,
      ) {
        if (type === "storage") listeners.delete(listener);
      },
    };

    const app: App = {
      store,
      api: null as unknown as App["api"],
      disk,
      pendingReads: [],
      pendingWrites: [],
      errors: [],
      writeMode: "ok",
      loadGeneration: 0,
      clearEpoch: 0,
      storageArea,
      listeners,
    };

    const persistStorage = persistCore.createStorage<Saved>(
      () => storageArea as never,
      persistCore.jsonCodec<Saved>(),
    )!;

    const api = persistCore.persistSource<StoreState, Saved>(
      {
        getState: store.getState,
        setState: store.setState,
        subscribe(listener: () => void) {
          subscribers.add(listener);
          return { unsubscribe: () => subscribers.delete(listener) };
        },
      },
      {
        name: KEY,
        storage: persistStorage,
        skipHydration: true,
        crossTab: true,
        crossTabEventTarget: target as never,
        onCrossTabRemove: () => store.setState(() => ({ value: 0 })),
        onError: (error) => {
          app.errors.push(error);
        },
      },
    );

    app.api = api;
    // Track every hydrate START (skipHydration lets us attach before the first).
    api.onHydrate(() => {
      app.loadGeneration++;
    });
    // Start the initial load under our tracked generation.
    void api.rehydrate();
    return app;
  },

  async act(app, action) {
    const before = snapshot(app);
    let stale: boolean | undefined;

    switch (action.op) {
      case "set": {
        app.store.setState(() => ({ value: action.value }));
        break;
      }
      case "rehydrate": {
        void app.api.rehydrate();
        break;
      }
      case "clear": {
        app.clearEpoch++;
        void app.api.clearStorage();
        break;
      }
      case "otherTabWrite": {
        app.disk.set(KEY, encoded(action.value));
        break;
      }
      case "crossTabChange":
      case "crossTabRemove": {
        const isRemove = action.op === "crossTabRemove";
        const key = action.keyMatch ? KEY : "some-other-key";
        if (isRemove && action.keyMatch) {
          app.clearEpoch++;
          app.disk.delete(KEY); // the other tab removed the entry
        }
        const event: CrossTabEvent = {
          key,
          newValue: isRemove ? null : (app.disk.get(KEY) ?? encoded(-1)),
          storageArea: app.storageArea,
        };
        for (const listener of Array.from(app.listeners)) listener(event);
        break;
      }
      case "armWrite": {
        app.writeMode = action.mode;
        break;
      }
      case "completeRead": {
        if (app.pendingReads.length === 0) break;
        const index =
          action.which === "oldest" ? 0 : app.pendingReads.length - 1;
        const [read] = app.pendingReads.splice(index, 1);
        if (!read) break;
        stale =
          read.gen < app.loadGeneration || read.clearEpoch < app.clearEpoch;
        if (action.outcome === "fail") {
          read.reject(new Error("read failed"));
        } else {
          const raw =
            action.capture === "start"
              ? read.started
              : (app.disk.get(KEY) ?? null);
          read.resolve(raw);
        }
        break;
      }
      case "completeWrite": {
        if (app.pendingWrites.length === 0) break;
        const index =
          action.which === "oldest" ? 0 : app.pendingWrites.length - 1;
        const [write] = app.pendingWrites.splice(index, 1);
        write?.resolve();
        break;
      }
    }

    await drain();
    return { action, before, after: snapshot(app), stale };
  },

  observe(app) {
    return snapshot(app);
  },

  close(app) {
    app.api.destroy();
    for (const read of app.pendingReads.splice(0)) read.resolve(null);
    for (const write of app.pendingWrites.splice(0)) write.resolve();
  },
});

export default test<Act, State, { persist: typeof persistHost }>({
  id: "persist-lifecycle",
  description:
    "persist hydration races, local writes, failed loads, cross-tab events and clear/reset against real persistSource",
  maxSteps: 14,
  hosts: { persist: persistHost },
  state: (): State => ({
    sawHydrated: false,
    mustStayCleared: false,
    hits: [],
  }),
  choices(w): Choice<Act>[] {
    const snap = w.snapshots.persist;
    const actions: Choice<Act>[] = [
      choice<Act>({ op: "set", value: 1 }, 3),
      choice<Act>({ op: "set", value: 2 }, 3),
      choice<Act>({ op: "rehydrate" }, 2),
      choice<Act>({ op: "clear" }, 2),
      choice<Act>({ op: "crossTabChange", keyMatch: true }, 2),
      choice<Act>({ op: "crossTabChange", keyMatch: false }, 1),
      choice<Act>({ op: "crossTabRemove", keyMatch: true }, 1),
      choice<Act>({ op: "crossTabRemove", keyMatch: false }, 1),
      choice<Act>({ op: "otherTabWrite", value: 1 }, 1),
      choice<Act>({ op: "otherTabWrite", value: 2 }, 1),
      choice<Act>({ op: "armWrite", mode: "failSync" }, 1),
      choice<Act>({ op: "armWrite", mode: "failAsync" }, 1),
      choice<Act>({ op: "armWrite", mode: "slow" }, 1),
      choice<Act>({ op: "armWrite", mode: "ok" }, 1),
    ];
    if (snap.readPending > 0) {
      actions.push(
        choice<Act>(
          {
            op: "completeRead",
            which: "oldest",
            outcome: "ok",
            capture: "current",
          },
          3,
        ),
        choice<Act>(
          {
            op: "completeRead",
            which: "oldest",
            outcome: "ok",
            capture: "start",
          },
          2,
        ),
        choice<Act>(
          {
            op: "completeRead",
            which: "newest",
            outcome: "ok",
            capture: "current",
          },
          4,
        ),
        choice<Act>(
          {
            op: "completeRead",
            which: "newest",
            outcome: "ok",
            capture: "start",
          },
          2,
        ),
        choice<Act>(
          {
            op: "completeRead",
            which: "oldest",
            outcome: "fail",
            capture: "start",
          },
          1,
        ),
        choice<Act>(
          {
            op: "completeRead",
            which: "newest",
            outcome: "fail",
            capture: "start",
          },
          1,
        ),
      );
    }
    if (snap.writePending > 0) {
      actions.push(
        choice<Act>({ op: "completeWrite", which: "oldest" }, 2),
        choice<Act>({ op: "completeWrite", which: "newest" }, 2),
      );
    }
    return actions;
  },
  act(w, action) {
    w.hosts.persist.send(action);
  },
  reply(w, _sent, reply) {
    const { action, before, after, stale } = reply as ActResult;
    const hit = (label: string) => {
      if (!w.state.hits.includes(label)) w.state.hits.push(label);
    };
    if (after.hasHydrated) w.state.sawHydrated = true;
    if (after.errors > before.errors) hit("write-failure");

    switch (action.op) {
      case "set": {
        hit("local-set");
        w.state.mustStayCleared = false;
        expect(after.mem, "local-set-lands").toEqual(action.value);
        if (
          before.mem !== action.value &&
          after.errors === before.errors &&
          after.readPending === 0
        ) {
          expect(after.disk, "local-write-reaches-storage").toEqual(
            action.value,
          );
        }
        break;
      }
      case "clear": {
        hit("clear");
        expect(after.disk, "clear-removes-key").toEqual(null);
        expect(after.mem, "clear-keeps-mem").toEqual(before.mem);
        w.state.mustStayCleared = true;
        break;
      }
      case "crossTabChange": {
        if (action.keyMatch) hit("cross-tab-change");
        if (!action.keyMatch) {
          expect(after.mem, "cross-tab-other-key-ignored").toEqual(before.mem);
        }
        break;
      }
      case "crossTabRemove": {
        if (action.keyMatch) hit("cross-tab-remove");
        if (action.keyMatch) {
          expect(after.mem, "cross-tab-remove-resets").toEqual(0);
          expect(after.disk, "cross-tab-remove-keeps-key-absent").toEqual(null);
          w.state.mustStayCleared = true;
        } else {
          expect(after.mem, "cross-tab-other-key-ignored").toEqual(before.mem);
        }
        break;
      }
      case "otherTabWrite": {
        expect(after.disk, "other-tab-write-in-storage").toEqual(action.value);
        expect(after.mem, "other-tab-write-does-not-touch-mem").toEqual(
          before.mem,
        );
        w.state.mustStayCleared = false;
        break;
      }
      case "completeRead": {
        if (stale) hit("stale-load");
        if (action.outcome === "fail") hit("failed-load");
        if (stale) {
          expect(after.mem, "stale-load-ignored").toEqual(before.mem);
          expect(after.disk, "stale-load-writes-nothing").toEqual(before.disk);
        }
        if (action.outcome === "fail") {
          expect(after.mem, "failed-load-keeps-mem").toEqual(before.mem);
          const keptDisk =
            after.disk === before.disk || after.disk === after.mem;
          expect(keptDisk, "failed-load-keeps-disk").toEqual(true);
        }
        break;
      }
      case "completeWrite": {
        hit("slow-write");
        break;
      }
      default: {
        break;
      }
    }
  },
  check(w) {
    for (const label of w.state.hits) w.collect(label);
    const snap = w.snapshots.persist;
    if (w.state.sawHydrated) {
      expect(snap.hasHydrated, "hasHydrated-monotonic").toEqual(true);
    }
    if (w.state.mustStayCleared) {
      expect(snap.disk, "cleared-key-stays-absent").toEqual(null);
    }
  },
});
