import { describe, expect, it } from "bun:test";

import { FormApi } from "@tanstack/form-core";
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

  it("doesn't replace what somebody wrote while the storage was answering", async () => {
    const { form, storage } = await setup();
    form.set("name", "Ada");
    form.set("letter", "Dear team");

    const slow: PersistStorage<Draft> = {
      ...storage,
      getItem: async (name) => {
        await later(20);
        return storage.getItem(name);
      },
    };
    const next = makeForm();
    next.persist({ storage: slow });
    next.set("name", "Grace");
    await later(40);
    expect(next.values().name).toBe("Grace");
    expect(next.values().letter).toBe("Dear team");
    expect((await storage.getItem("application"))?.state.name).toBe("Grace");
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

describe.each(["react-hook-form", "tanstack-form"])("%s", (name) => {
  itImportsOnlyFromCore(new URL(`./${name}.ts`, import.meta.url));
});
