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
  onError?: () => void;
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

/** A field that is there only after `persistForm` was attached: a tab, a step, a lazy part. */
const LATE_FIELDS = {
  "React Hook Form": () => {
    const form = createFormControl<Values>({
      defaultValues: structuredClone(EMPTY),
    });
    return {
      persist: (options: Options) =>
        persistHookForm(form, {
          name: "application",
          fields: FIELDS,
          ...options,
        }),
      show: () => void form.register("letter"),
      type: (value: string) => form.setValue("letter", value),
      value: () => form.getValues("letter"),
    };
  },
  "TanStack Form": () => {
    const form = new FormApi({ defaultValues: structuredClone(EMPTY) });
    form.mount();
    // `useForm` of React hands out a copy. Only a field knows the form behind it.
    const copy = {
      ...form,
      get state() {
        return form.state;
      },
    };
    return {
      persist: (options: Options) =>
        persistTanStackForm(copy, {
          name: "application",
          fields: FIELDS,
          ...options,
        }),
      show: () => void new FieldApi({ form, name: "letter" }).mount(),
      type: (value: string) => form.setFieldValue("letter", value),
      value: () => form.state.values.letter,
    };
  },
};

describe.each(Object.entries(LATE_FIELDS))(
  "a field that appears later in %s",
  (_, open) => {
    it.each(["is slow", "has failed"])(
      "keeps its draft when written and erased before it arrives, and the read %s",
      async (read) => {
        const memory = new MemoryStorage();
        const storage = createJSONStorage<Draft>(() => memory)!;
        await storage.setItem("application", {
          state: { letter: "Dear team" } as Draft,
        });
        let reads = 0;
        let answer!: () => void;
        const answered = new Promise<void>((resolve) => (answer = resolve));
        const form = open();
        form.persist({
          storage: {
            ...storage,
            getItem: async (name) => {
              if (++reads === 1 && read === "has failed") {
                throw new Error("offline");
              }
              await answered;
              return storage.getItem(name);
            },
          },
          onError: () => {},
        });
        await later();
        form.show();
        await later();
        form.type("N");
        await later();
        form.type("");
        answer();
        await later(20);
        expect(form.value()).toBe("Dear team");
        const saved = await storage.getItem("application");
        expect(saved?.state.letter).toBe("Dear team");
      },
    );
  },
);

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
