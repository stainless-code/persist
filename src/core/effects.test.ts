import { afterEach, describe, expect, it } from "bun:test";

import { autorun, observable, reaction, runInAction, toJS } from "mobx";
import { createPinia, defineStore } from "pinia";
import { proxy } from "valtio/vanilla";
import {
  effectScope,
  getCurrentScope,
  reactive,
  toRaw,
  watch,
  watchEffect,
} from "vue";

import { persistObservable } from "../adapters/sources/mobx";
import { persistStore } from "../adapters/sources/pinia";
import { persistProxy } from "../adapters/sources/valtio";
import { MemoryStorage } from "../testing/memory-storage";
import { createJSONStorage, persistSource } from "./persist-core";
import type {
  PersistableSource,
  PersistApi,
  PersistOptions,
} from "./persist-core";

interface State {
  count: number;
}

const settle = (ms = 3) => new Promise((resolve) => setTimeout(resolve, ms));

type Api = PersistApi<State, State>;
type Options = PersistOptions<State, State>;
interface Library {
  attach: (options: Options) => Api;
  run: (effect: () => void) => () => void;
  add: () => void;
  /** The empty state, put into the store as an app does. */
  reset: () => void;
}

/** With a source as an app writes it: nothing in it knows of effects. */
const withSource = ({
  source,
  ...rest
}: Omit<Library, "attach"> & {
  source: PersistableSource<State>;
}): Library => ({
  ...rest,
  attach: (options) => persistSource(source, options),
});

/**
 * Libraries that notice what an effect reads, and Valtio, whose changes are told later too.
 * `run` starts an effect and returns how to stop it.
 */
const libraries: Record<string, () => Library> = {
  "Vue, with a source of your own": () => {
    const state = reactive({ count: 0 });
    return withSource({
      source: {
        getState: () => ({ ...state }),
        setState: (updater) =>
          void Object.assign(state, updater({ ...toRaw(state) })),
        subscribe: (listener) => {
          const scope = effectScope(true);
          scope.run(() => watch(state, () => listener(), { deep: true }));
          return { unsubscribe: () => scope.stop() };
        },
      },
      run: (effect) => watchEffect(effect),
      add: () => void state.count++,
      reset: () => void Object.assign(state, { count: 0 }),
    });
  },
  "MobX, with a source of your own": () => {
    const state = observable({ count: 0 });
    return withSource({
      source: {
        getState: () => toJS(state),
        setState: (updater) =>
          runInAction(() => void Object.assign(state, updater(toJS(state)))),
        subscribe: (listener) => ({
          unsubscribe: reaction(
            () => toJS(state),
            () => listener(),
          ),
        }),
      },
      run: autorun,
      add: () => runInAction(() => void state.count++),
      reset: () => runInAction(() => void (state.count = 0)),
    });
  },
  Pinia: () => {
    const useStore = defineStore("app", { state: () => ({ count: 0 }) });
    const store = useStore(createPinia());
    return {
      attach: (options) => persistStore(store, options),
      run: (effect) => watchEffect(effect),
      add: () => void store.count++,
      reset: () => store.$reset(),
    };
  },
  MobX: () => {
    const state = observable({ count: 0 });
    return {
      attach: (options) => persistObservable(state, options),
      run: autorun,
      add: () => runInAction(() => void state.count++),
      reset: () => runInAction(() => void (state.count = 0)),
    };
  },
  Valtio: () => {
    const state = proxy({ count: 0 });
    return {
      attach: (options) => persistProxy(state, options),
      run: (effect) => watchEffect(effect),
      add: () => void state.count++,
      reset: () => void Object.assign(state, { count: 0 }),
    };
  },
};

const elsewhere = new MemoryStorage();
const calls: Record<string, (api: Api, reset: () => void) => unknown> = {
  switchTo: (api, reset) => api.switchTo("other", reset),
  clearStorage: (api) => api.clearStorage(),
  rehydrate: (api) => api.rehydrate(),
  flush: (api) => api.flush(),
  setOptions: (api) => api.setOptions({ version: 0 }),
  "setOptions with a name": (api) => api.setOptions({ name: "other" }),
  "setOptions with a storage": (api) =>
    api.setOptions({ storage: createJSONStorage<State>(() => elsewhere) }),
  "setOptions with a name, and rehydrate": (api) => {
    api.setOptions({ name: "other" });
    return api.rehydrate();
  },
  getOptions: (api) => api.getOptions(),
  hasHydrated: (api) => api.hasHydrated(),
  getSaveStatus: (api) => api.getSaveStatus(),
  onHydrate: (api) => api.onHydrate(() => {}),
  onFinishHydration: (api) => api.onFinishHydration(() => {}),
  onSaveStatus: (api) => api.onSaveStatus(() => {}),
  "attach, destroy and attach": (api) => api.destroy(),
};

const world = globalThis as { document?: unknown };
const { NODE_ENV } = process.env;
afterEach(() => {
  process.env.NODE_ENV = NODE_ENV;
  delete world.document;
});

for (const [library, create] of Object.entries(libraries)) {
  for (const mode of ["production", "development"]) {
    describe(`an effect of ${library}, in ${mode}`, () => {
      /** How often it runs with three changes after it. The fault would never end. */
      const countRuns = async ({ run, add }: Library, effect: () => void) => {
        let runs = 0;
        const stop = run(() => {
          if (++runs < 10) effect();
        });
        await settle();
        for (let i = 0; i < 3; i++) {
          add();
          await settle();
        }
        stop();
        return runs;
      };
      const setUp = (more?: Partial<Options>) => {
        process.env.NODE_ENV = mode;
        world.document = {};
        const memory = new MemoryStorage();
        const options = {
          name: "app",
          storage: createJSONStorage<State>(() => memory),
          ...more,
        };
        return { memory, options, ...create() };
      };

      // In development, the devtools read the start of each store that is attached.
      const isAttaching = (name: string) =>
        name.startsWith("attach") && mode === "development";

      it.skipIf(isAttaching("attach"))("attaches once", async () => {
        const { memory, options, ...rest } = setUp();
        const runs = await countRuns(rest, () => {
          rest.attach(options);
        });
        expect(runs).toBe(1);
        expect(memory.getItem("app")).toContain('"count":3');
      });

      for (const [name, call] of Object.entries(calls)) {
        it.skipIf(isAttaching(name))(`calls \`${name}\` once`, async () => {
          // With a change that waits, `destroy` reads the store, as it always has.
          const isDestroying = name.startsWith("attach");
          for (const throttleMs of isDestroying
            ? [undefined]
            : [undefined, 1]) {
            elsewhere.clear();
            const { memory, options, ...rest } = setUp({ throttleMs });
            const api = rest.attach(options);
            await settle();
            // Told or not, it still waits when the effect runs.
            rest.add();
            // A source of your own has to have told a change before a switch.
            if (name === "switchTo") await null;
            const runs = await countRuns(rest, () => {
              void call(api, rest.reset);
              if (isDestroying) rest.attach(options);
            });
            expect(runs).toBe(1);
            const { name: key, storage } = api.getOptions();
            const now = storage === options.storage ? memory : elsewhere;
            // One that is loaded again takes what is there.
            expect(now.getItem(key)).toContain('"count":');
            await settle();
            if (name === "switchTo") {
              expect(memory.getItem("app")).toContain('"count":1');
              expect(now.getItem(key)).toContain('"count":3');
            } else if (!name.includes("rehydrate"))
              expect(now.getItem(key)).toContain('"count":4');
          }
        });
      }
    });
  }
}

/** An effect of the app that switches by itself: `user` is the only thing it may follow. */
const followers: Record<
  string,
  () => { user: { name: string }; library: Library }
> = Object.fromEntries(
  Object.entries(libraries).map(([name, create]) => [
    name,
    () => ({
      user: name.startsWith("MobX")
        ? observable({ name: "ada" })
        : reactive({ name: "ada" }),
      library: create(),
    }),
  ]),
);
for (const [name, create] of Object.entries(followers)) {
  it.each([undefined, 1])(
    `an effect switches only when the user changes, with ${name}, \`throttleMs\` %p`,
    async (throttleMs) => {
      const { user, library } = create();
      const { add, attach, reset, run } = library;
      const memory = new MemoryStorage();
      const api = attach({
        name: "app",
        storage: createJSONStorage<State>(() => memory),
        throttleMs,
      });
      await settle();
      const runs: string[] = [];
      const stop = run(() => {
        if (runs.push(user.name) < 10)
          void api.switchTo(`app:${user.name}`, reset);
      });
      const count = (of: string) =>
        JSON.parse(memory.getItem(`app:${of}`) ?? "null")?.state.count;
      await settle();
      add();
      add();
      await settle();
      expect(count("ada")).toBe(2);
      // A change in the same moment, which some stores haven't told yet.
      add();
      if (!name.includes("your own")) runInAction(() => (user.name = "bea"));
      else {
        await null;
        runInAction(() => (user.name = "bea"));
      }
      await settle();
      expect(count("ada")).toBe(3);
      add();
      await settle();
      expect(count("bea")).toBe(1);
      runInAction(() => (user.name = "ada"));
      await settle();
      add();
      await settle();
      expect(count("ada")).toBe(4);
      expect(count("bea")).toBe(1);
      expect(runs).toEqual(["ada", "bea", "ada"]);
      stop();
    },
  );
}

it("Pinia leaves nothing behind in the scope of a component", async () => {
  const { attach, add } = libraries.Pinia!();
  const memory = new MemoryStorage();
  const scope = effectScope();
  await scope.run(async () => {
    const api = attach({
      name: "app",
      storage: createJSONStorage<State>(() => memory),
    });
    const { effects } = getCurrentScope() as unknown as { effects?: unknown[] };
    const before = effects?.length ?? 0;
    await settle();
    add();
    scope.run(() => api.setOptions({ name: "other" }));
    scope.run(() => void api.clearStorage());
    expect(effects?.length ?? 0).toBe(before);
    await settle();
  });
  expect(memory.getItem("app")).toContain('"count":1');
  scope.stop();
});
