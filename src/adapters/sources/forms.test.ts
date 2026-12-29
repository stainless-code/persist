import { describe, expect, it, test } from "bun:test";

import { FieldApi, FormApi } from "@tanstack/form-core";
import { createFormControl } from "react-hook-form";

import { createJSONStorage } from "../../core/persist-core";
import type { PersistStorage } from "../../core/persist-core";
import { itImportsOnlyFromCore } from "../../testing/assert-core-only-imports";
import { MemoryStorage } from "../../testing/memory-storage";
import { persistForm as persistHookForm } from "./react-hook-form";
import { persistForm as persistTanStackForm } from "./tanstack-form";

interface Values {
  name: string;
  letter: string;
  password: string;
  skills: { title: string }[];
}

const EMPTY: Values = { name: "", letter: "", password: "", skills: [] };
const FIELDS = ["name", "letter", "skills"] as const;
type Draft = Pick<Values, (typeof FIELDS)[number]>;
interface Options {
  storage: PersistStorage<Draft>;
  name?: string;
  throttleMs?: number;
}

const later = (ms = 5) =>
  new Promise<void>((resolve) => setTimeout(resolve, ms));

/** The same steps with each library. */
const LIBRARIES = {
  "React Hook Form": () => {
    const form = createFormControl<Values>({
      defaultValues: structuredClone(EMPTY),
    });
    return {
      set: <K extends keyof Values>(field: K, value: Values[K]) =>
        form.setValue(field as "name", value as string),
      setSkill: (title: string) => form.setValue("skills.0.title", title),
      values: () => form.getValues(),
      reset: (defaults?: Values) => form.reset(defaults),
      send: (work: () => Promise<void> | void) =>
        form
          .handleSubmit(work)()
          .catch(() => {}),
      persist: (options: Options) =>
        persistHookForm(form, {
          name: "application",
          fields: FIELDS,
          ...options,
        }),
    };
  },
  "TanStack Form": () => {
    let work: () => Promise<void> | void = () => {};
    const form = new FormApi({
      defaultValues: structuredClone(EMPTY),
      onSubmit: () => work(),
    });
    form.mount();
    return {
      set: <K extends keyof Values>(field: K, value: Values[K]) =>
        form.setFieldValue(field as "name", value as string),
      setSkill: (title: string) => form.setFieldValue("skills[0].title", title),
      values: () => form.state.values,
      reset: (defaults?: Values) => form.reset(defaults),
      send: (next: () => Promise<void> | void) => {
        work = next;
        return form.handleSubmit().catch(() => {});
      },
      persist: (options: Options) =>
        persistTanStackForm(form, {
          name: "application",
          fields: FIELDS,
          ...options,
        }),
    };
  },
};

describe.each(Object.entries(LIBRARIES))("a draft in %s", (_, makeForm) => {
  const setup = async () => {
    const memory = new MemoryStorage();
    const storage = createJSONStorage<Draft>(() => memory)!;
    const saved = (name = "application"): Draft | undefined => {
      const raw = memory.getItem(name);
      return raw ? JSON.parse(raw).state : undefined;
    };
    const form = makeForm();
    const draft = form.persist({ storage });
    await later();
    return { draft, form, memory, saved, storage };
  };

  it("comes back in a new form", async () => {
    const { form, storage } = await setup();
    form.set("name", "Ada");
    form.set("skills", [{ title: "Mathematics" }]);

    const next = makeForm();
    next.persist({ storage });
    await later();
    expect(next.values()).toEqual({
      ...EMPTY,
      name: "Ada",
      skills: [{ title: "Mathematics" }],
    });
  });

  it("holds only the named fields", async () => {
    const { form, memory } = await setup();
    form.set("password", "secret");
    expect(memory.getItem("application")).toBeNull();
    form.set("name", "Ada");
    form.set("password", "secret 2");
    expect(memory.getItem("application")).not.toContain("secret");
  });

  it("is gone when nothing is left in the form", async () => {
    const { form, saved } = await setup();
    expect(saved()).toBeUndefined();
    form.set("name", "Ada");
    expect(saved()?.name).toBe("Ada");
    form.set("name", "");
    expect(saved()).toBeUndefined();
  });

  it("is written once for each change", async () => {
    const { form, storage } = await setup();
    let writes = 0;
    const counting: PersistStorage<Draft> = {
      ...storage,
      setItem: (name, value) => {
        writes++;
        return storage.setItem(name, value);
      },
    };
    form.persist({ name: "counted", storage: counting });
    await later();
    form.set("name", "Ada");
    form.set("letter", "Dear team");
    await form.send(() => later());
    expect(writes).toBe(2);
  });

  it("is gone after a reset", async () => {
    const { form, saved } = await setup();
    form.set("name", "Ada");
    form.reset();
    expect(form.values().name).toBe("");
    expect(saved()).toBeUndefined();
  });

  it("is gone once the form was sent, and starts again with the next change", async () => {
    const { form, saved } = await setup();
    form.set("name", "Ada");
    await form.send(() => later());
    expect(form.values().name).toBe("Ada");
    expect(saved()).toBeUndefined();
    form.set("name", "Ada L.");
    expect(saved()?.name).toBe("Ada L.");
    await form.send(() => later());
    expect(saved()).toBeUndefined();
  });

  it("sees a change inside a list that was sent before", async () => {
    const { form, saved } = await setup();
    form.set("skills", [{ title: "Mathematics" }]);
    await form.send(() => {});
    expect(saved()).toBeUndefined();
    form.setSkill("Machines");
    expect(saved()?.skills).toEqual([{ title: "Machines" }]);
  });

  it("stays when sending fails", async () => {
    const { form, saved } = await setup();
    form.set("name", "Ada");
    await form.send(async () => {
      await later();
      throw new Error("offline");
    });
    expect(saved()?.name).toBe("Ada");
    await form.send(() => {});
    expect(saved()).toBeUndefined();
  });

  it("keeps what was written while the form was on its way", async () => {
    const { form, saved } = await setup();
    form.set("name", "Ada");
    await form.send(async () => {
      await later();
      form.set("letter", "One more thing");
    });
    expect(saved()?.letter).toBe("One more thing");
  });

  it("can be the same text again after a reset", async () => {
    const { form, saved } = await setup();
    form.set("name", "Ada");
    await form.send(() => {});
    form.reset();
    form.set("name", "Ada");
    expect(saved()?.name).toBe("Ada");
  });

  /** A draft that was saved before, in a storage that takes its time. */
  const setupSlow = async (name = "application") => {
    const { form: before, saved, storage } = await setup();
    before.persist({ name, storage });
    await later();
    before.set("name", "Ada");
    before.set("letter", "Dear team");
    const slow: PersistStorage<Draft> = {
      ...storage,
      getItem: async (key) => {
        await later(20);
        return storage.getItem(key);
      },
    };
    const form = makeForm();
    const draft = form.persist({ name, storage: slow });
    return { draft, form, saved: () => saved(name), storage };
  };

  it("doesn't replace what somebody wrote while the storage was answering", async () => {
    const { form, saved } = await setupSlow();
    form.set("name", "Grace");
    await later(40);
    expect(form.values().name).toBe("Grace");
    expect(form.values().letter).toBe("Dear team");
    expect(saved()?.name).toBe("Grace");
  });

  it("leaves a field empty that was cleared while the storage was answering", async () => {
    const { form, saved } = await setupSlow();
    form.set("name", "G");
    form.set("name", "");
    await later(40);
    expect(form.values().name).toBe("");
    expect(form.values().letter).toBe("Dear team");
    expect(saved()?.name).toBe("");
  });

  it("takes a later change of another tab, also in a field that was cleared before", async () => {
    const { draft, form, storage } = await setupSlow();
    form.set("name", "G");
    form.set("name", "");
    await later(40);
    await storage.setItem("application", {
      state: { name: "Tab 2", letter: "Dear team", skills: [] },
    });
    await draft.rehydrate();
    expect(form.values().name).toBe("Tab 2");
  });

  it("saves what was written before a slow storage answered, also after destroy", async () => {
    const { draft, form, saved } = await setupSlow();
    form.set("name", "Grace");
    draft.destroy();
    form.set("name", "Somebody else");
    await later(60);
    expect(saved()).toMatchObject({ name: "Grace", letter: "Dear team" });
    expect(form.values().name).toBe("Somebody else");
    expect(form.values().letter).toBe("");
  });

  it("doesn't come back into another record when the storage answers late", async () => {
    const { form, saved } = await setupSlow("record-1");
    form.set("letter", "Unsent");
    form.reset({ ...EMPTY, name: "Record 2" });
    await later(40);
    expect(form.values()).toEqual({ ...EMPTY, name: "Record 2" });
    expect(saved()).toMatchObject({ name: "Ada", letter: "Unsent" });
  });

  it("stays when the next record differs only in a field that isn't saved", async () => {
    const { form, saved } = await setup();
    form.set("name", "Unsent");
    form.reset({ ...EMPTY, password: "of record 2" });
    expect(saved()?.name).toBe("Unsent");
    expect(form.values().name).toBe("");
  });

  it("saves the first change when it starts on a form that was sent before", async () => {
    const { draft, form, saved, storage } = await setup();
    form.set("name", "Ada");
    await form.send(() => {});
    draft.destroy();
    form.persist({ storage });
    await later();
    form.set("name", "Ada L.");
    expect(saved()?.name).toBe("Ada L.");
  });

  it("stays when it isn't clear which text was sent", async () => {
    const { form, saved } = await setup();
    form.set("name", "A");
    await form.send(async () => {
      await later();
      form.set("name", "B");
    });
    expect(saved()?.name).toBe("B");
    form.set("name", "A");
    expect(saved()?.name).toBe("A");
  });

  it("isn't lost or mixed up when the form shows another record", async () => {
    const { form, saved, storage } = await setup();
    const draft = form.persist({ name: "record-1", storage, throttleMs: 15 });
    await later();
    form.set("letter", "Half a sent");
    form.reset({ ...EMPTY, name: "Record 2" });
    await later(30);
    draft.destroy();
    expect(saved("record-1")?.letter).toBe("Half a sent");
    expect(form.values()).toEqual({ ...EMPTY, name: "Record 2" });
  });

  it("goes on after the app saved, and took the answer as the new defaults", async () => {
    const { form, saved } = await setup();
    form.set("name", " Ada ");
    await form.send(() => form.reset({ ...EMPTY, name: "Ada" }));
    expect(form.values().name).toBe("Ada");
    expect(saved()).toBeUndefined();
    form.set("name", "Ada L.");
    expect(saved()?.name).toBe("Ada L.");
    form.reset();
    expect(form.values().name).toBe("Ada");
    expect(saved()).toBeUndefined();
  });

  it("belongs to the one who wrote it, and the next user gets an empty form", async () => {
    const { draft, form, memory, saved, storage } = await setup();
    const reset = () => form.reset(structuredClone(EMPTY));
    form.set("password", "of a");
    form.set("name", "Ada");
    form.set("skills", [{ title: "Mathematics" }]);
    await storage.setItem("b", {
      state: { ...EMPTY, letter: "by b" },
      version: 0,
    });
    await draft.switchTo("b", reset);
    await later();
    expect(form.values()).toEqual({ ...EMPTY, letter: "by b" });
    form.set("name", "Bea");
    expect(saved("b")).toEqual({ name: "Bea", letter: "by b", skills: [] });

    await draft.switchTo("c", reset);
    await later();
    expect(form.values()).toEqual(EMPTY);
    expect(memory.getItem("c")).toBeNull();
    await draft.switchTo("application", reset);
    await later();
    expect(form.values()).toEqual({
      ...EMPTY,
      name: "Ada",
      skills: [{ title: "Mathematics" }],
    });
    form.reset();
    expect(saved()).toBeUndefined();
    expect(saved("b")).toBeDefined();
  });

  it("doesn't show the next user the record of the last one", async () => {
    const { draft, form, memory, saved } = await setup();
    // The app shows a record of Ada, whose values are the default ones now.
    form.reset({ ...EMPTY, name: "Ada", password: "of a" });
    form.set("letter", "Dear");
    await draft.switchTo("b", () => form.reset(structuredClone(EMPTY)));
    await later();
    expect(form.values()).toEqual(EMPTY);
    expect(memory.getItem("b")).toBeNull();
    expect(saved()).toMatchObject({ name: "Ada", letter: "Dear" });
  });

  it("goes to the last one when two switches overlap", async () => {
    const { draft, form, memory, saved } = await setup();
    const reset = () => form.reset(structuredClone(EMPTY));
    memory.setItem("c", '{"state":{"name":"Cleo"},"version":0}');
    form.set("name", "Ada");
    await draft.switchTo("b", reset);
    const second = draft.switchTo("b", reset);
    form.set("name", "of nobody");
    await Promise.all([second, draft.switchTo("c", reset)]);
    await later();
    expect(form.values()).toEqual({ ...EMPTY, name: "Cleo" });
    expect(saved("b")).toBeUndefined();
    expect(saved()?.name).toBe("Ada");
  });

  it("is completed first when the last user wrote before it was loaded", async () => {
    const { draft: first, form, memory, saved } = await setup();
    first.destroy();
    memory.setItem("slow", '{"state":{"letter":"Dear"},"version":0}');
    memory.setItem("b", '{"state":{"letter":"by b"},"version":0}');
    const draft = form.persist({
      name: "slow",
      storage: createJSONStorage<Draft>(() => ({
        async getItem(name) {
          await later(10);
          return memory.getItem(name);
        },
        setItem: (name, raw) => memory.setItem(name, raw),
        removeItem: (name) => memory.removeItem(name),
      }))!,
    });
    form.set("name", "Ada");
    const switched = draft.switchTo("b", () =>
      form.reset(structuredClone(EMPTY)),
    );
    form.set("name", "of nobody");
    await switched;
    await later();
    expect(saved("slow")).toMatchObject({ name: "Ada", letter: "Dear" });
    expect(form.values()).toEqual({ ...EMPTY, letter: "by b" });
    draft.destroy();

    // Closed while it waits: the draft is completed, and the form stays as it is.
    memory.setItem("again", '{"state":{"letter":"Dear"},"version":0}');
    form.reset(structuredClone(EMPTY));
    const other = form.persist({
      name: "again",
      storage: createJSONStorage<Draft>(() => ({
        async getItem(name) {
          await later(10);
          return memory.getItem(name);
        },
        setItem: (name, raw) => memory.setItem(name, raw),
        removeItem: (name) => memory.removeItem(name),
      }))!,
    });
    form.set("name", "Ada");
    const late = other.switchTo("b", () => form.reset(structuredClone(EMPTY)));
    other.destroy();
    expect(late).rejects.toThrow("`destroy`");
    await later(20);
    expect(saved("again")).toMatchObject({ name: "Ada", letter: "Dear" });
    expect(form.values().name).toBe("Ada");
    expect(other.getOptions().name).toBe("again");
  });

  it("isn't changed by a send of the last user that ends after the switch", async () => {
    const { draft, form, saved } = await setup();
    form.set("name", "Ada");
    let arrive = () => {};
    const sent = form.send(
      () => new Promise<void>((resolve) => (arrive = resolve)),
    );
    await later();
    await draft.switchTo("b", () => form.reset(structuredClone(EMPTY)));
    form.set("name", "Bea");
    arrive();
    await sent;
    await later();
    expect(form.values().name).toBe("Bea");
    expect(saved("b")?.name).toBe("Bea");
    form.set("letter", "Dear");
    expect(saved("b")).toMatchObject({ name: "Bea", letter: "Dear" });
  });

  it("is saved for nobody when `reset` throws, until a later switch succeeds", async () => {
    const { draft, form, memory, saved } = await setup();
    form.set("name", "Ada");
    const failed = draft.switchTo("b", () => {
      throw new Error("no way");
    });
    expect(failed).rejects.toThrow("no way");
    await failed.catch(() => {});
    form.set("letter", "of nobody");
    await later();
    expect(memory.getItem("b")).toBeNull();
    await draft.switchTo("b", () => form.reset(structuredClone(EMPTY)));
    form.set("name", "Bea");
    expect(saved("b")).toMatchObject({ name: "Bea", letter: "" });
    expect(saved()).toMatchObject({ name: "Ada", letter: "" });
  });

  it("stays as it is after destroy, also when that comes in the middle of a switch", async () => {
    for (const isLate of [true, false]) {
      const { draft, form, saved } = await setup();
      const reset = () => form.reset(structuredClone(EMPTY));
      form.set("name", "Ada");
      if (isLate) draft.destroy();
      const switched = draft.switchTo("b", reset);
      draft.destroy();
      expect(switched).rejects.toThrow("`destroy`");
      await switched.catch(() => {});
      expect(form.values().name).toBe("Ada");
      form.set("letter", "after");
      await later();
      expect(saved("b")).toBeUndefined();
      expect(saved()).toMatchObject({ name: "Ada", letter: "" });
    }
  });

  it("stays as it is when it is closed on its way to the server, in the middle of a switch", async () => {
    for (const ticks of [0, 1, 2, 3, 5, 8]) {
      const { draft, form, memory, saved } = await setup();
      memory.setItem("b", '{"state":{"name":"Bea"},"version":0}');
      form.set("name", "Ada");
      // While it is sent, `destroy` has to wait.
      let arrive = () => {};
      const sent = form.send(
        () => new Promise<void>((resolve) => (arrive = resolve)),
      );
      await later();
      const switched = draft.switchTo("b", () =>
        form.reset(structuredClone(EMPTY)),
      );
      for (let tick = 0; tick < ticks; tick++) await Promise.resolve();
      const isLate = draft.getOptions().name === "b";
      draft.destroy();
      const before = form.values().name;
      await switched.catch(() => {});
      await later();
      if (!isLate) expect(before).toBe("Ada");
      expect(form.values().name).toBe(before);
      expect(draft.getOptions().name).toBe(isLate ? "b" : "application");
      form.set("letter", "after");
      await later();
      expect(JSON.stringify([saved("b"), saved()])).not.toContain("after");
      arrive();
      await sent;
      await later();
      expect(saved("b")?.name).toBe("Bea");
      // It arrived, so its draft is over.
      if (!isLate) expect(saved()).toBeUndefined();
    }
  });

  it("stops with destroy, and writes what still waits", async () => {
    const { form, saved, storage } = await setup();
    const draft = form.persist({ name: "slow", storage, throttleMs: 10_000 });
    await later();
    form.set("name", "Ada");
    expect(saved("slow")).toBeUndefined();
    draft.destroy();
    expect(saved("slow")?.name).toBe("Ada");
    form.set("name", "Grace");
    expect(saved("slow")?.name).toBe("Ada");
  });
});

test("a draft in TanStack Form comes back without waking the listeners of a field", async () => {
  const memory = new MemoryStorage();
  const storage = createJSONStorage<{ province: string; country: string }>(
    () => memory,
  )!;
  await storage.setItem("address", {
    state: { province: "Ontario", country: "CA" },
  });
  const form = new FormApi({ defaultValues: { province: "", country: "" } });
  form.mount();
  new FieldApi({
    form,
    name: "country",
    listeners: { onChange: () => form.setFieldValue("province", "") },
  }).mount();
  persistTanStackForm(form, {
    name: "address",
    storage,
    fields: ["province", "country"],
  });
  await later();
  expect(form.state.values).toEqual({ province: "Ontario", country: "CA" });
});

describe.each(["react-hook-form", "tanstack-form"])("%s", (name) => {
  itImportsOnlyFromCore(new URL(`./${name}.ts`, import.meta.url));
});
