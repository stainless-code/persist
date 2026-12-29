import { afterEach, describe, expect, it } from "bun:test";

import { autorun, observable, reaction, runInAction, toJS } from "mobx";
import { effectScope, reactive, toRaw, watch, watchEffect } from "vue";

import { MemoryStorage } from "../testing/memory-storage";
import { createJSONStorage, persistSource } from "./persist-core";
import type { PersistableSource, PersistApi } from "./persist-core";

interface State {
  count: number;
}

const settle = (ms = 3) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Libraries that notice what an effect reads, with a source as an app writes it: nothing in
 * it knows of effects. `run` starts an effect and returns how to stop it.
 */
const libraries: Record<
  string,
  () => {
    source: PersistableSource<State>;
    run: (effect: () => void) => () => void;
    add: () => void;
  }
> = {
  Vue: () => {
    const state = reactive({ count: 0 });
    return {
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
    };
  },
  MobX: () => {
    const state = observable({ count: 0 });
    return {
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
    };
  },
};

type Api = PersistApi<State, State>;
const calls: Record<string, (api: Api) => unknown> = {
  clearStorage: (api) => api.clearStorage(),
  rehydrate: (api) => api.rehydrate(),
  flush: (api) => api.flush(),
  setOptions: (api) => api.setOptions({ version: 0 }),
  "setOptions with a name": (api) => api.setOptions({ name: "other" }),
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
      const countRuns = async (
        { run, add }: ReturnType<typeof create>,
        effect: () => void,
      ) => {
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
      const setUp = () => {
        process.env.NODE_ENV = mode;
        world.document = {};
        const memory = new MemoryStorage();
        const options = {
          name: "app",
          storage: createJSONStorage<State>(() => memory),
        };
        return { memory, options, ...create() };
      };

      it("attaches once without a storage", async () => {
        const { source, run, add } = setUp();
        const runs = await countRuns({ source, run, add }, () => {
          const storage = undefined;
          persistSource(source, { name: "app", storage, onError() {} });
        });
        expect(runs).toBe(1);
      });

      it("attaches once", async () => {
        const { memory, options, ...rest } = setUp();
        const runs = await countRuns(rest, () => {
          persistSource(rest.source, options);
        });
        expect(runs).toBe(1);
        expect(memory.getItem("app")).toContain('"count":3');
      });

      for (const [name, call] of Object.entries(calls)) {
        it(`calls \`${name}\` once`, async () => {
          const { memory, options, ...rest } = setUp();
          const api = persistSource(rest.source, options);
          await settle();
          const runs = await countRuns(rest, () => {
            void call(api);
            if (name.startsWith("attach")) persistSource(rest.source, options);
          });
          expect(runs).toBe(1);
          const { name: key } = api.getOptions();
          expect(memory.getItem(key)).toContain('"count":3');
        });
      }
    });
  }
}
