import { FormApi, useForm as useTanStackForm } from "@tanstack/react-form";
import { act, cleanup, fireEvent, render } from "@testing-library/react";
import { StrictMode, useEffect, useState } from "react";
import { createFormControl, useForm as useHookForm } from "react-hook-form";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { persistForm as persistHookForm } from "../src/adapters/sources/react-hook-form";
import { persistForm as persistTanStackForm } from "../src/adapters/sources/tanstack-form";
import { createStorage, identityCodec } from "../src/core/persist-core";

interface Job {
  id: number;
  title: string;
  text: string;
}
interface Props {
  job: Job;
  onSend?: () => Promise<void> | void;
}

const disk = new Map<string, unknown>();
let wait = 0;
const pause = (ms = 0) => new Promise<void>((done) => setTimeout(done, ms));
const settle = (ms = 5) => act(() => pause(ms));
const storage = createStorage<unknown, any>(
  () => ({
    getItem: async (name) => {
      if (wait > 0) await pause(wait);
      return (structuredClone(disk.get(name)) as any) ?? null;
    },
    setItem: async (name, value) => void disk.set(name, structuredClone(value)),
    removeItem: async (name) => void disk.delete(name),
  }),
  identityCodec(),
)!;
const FIELDS = ["title", "text"] as const;
const save = (id: number, state: Partial<Job>) =>
  disk.set(`job:${id}`, { state, version: 0, timestamp: Date.now() });
const saved = (id: number) =>
  (disk.get(`job:${id}`) as { state: Partial<Job> } | undefined)?.state;

const job = (id: number, title = `Job ${id}`): Job => ({ id, title, text: "" });

function HookValues({ job, onSend }: Props) {
  const form = useHookForm({ values: job });
  useEffect(
    () =>
      persistHookForm(form, {
        name: `job:${job.id}`,
        fields: FIELDS,
        storage,
      }).destroy,
    [form, job.id],
  );
  const send = form.handleSubmit(async () => onSend?.());
  return (
    <form onSubmit={(event) => void send(event).catch(() => {})}>
      <input {...form.register("title")} aria-label="title" />
      <input {...form.register("text")} aria-label="text" />
      <button disabled={form.formState.isSubmitting}>Send</button>
    </form>
  );
}

function HookReset({ job, onSend }: Props) {
  const form = useHookForm({ defaultValues: job });
  useEffect(
    () =>
      persistHookForm(form, {
        name: `job:${job.id}`,
        fields: FIELDS,
        storage,
      }).destroy,
    [form, job.id],
  );
  useEffect(() => form.reset(job), [form, job]);
  const send = form.handleSubmit(async () => onSend?.());
  return (
    <form onSubmit={(event) => void send(event).catch(() => {})}>
      <input {...form.register("title")} aria-label="title" />
      <input {...form.register("text")} aria-label="text" />
      <button disabled={form.formState.isSubmitting}>Send</button>
    </form>
  );
}

function TanStack({ job, onSend }: Props) {
  const form = useTanStackForm({
    defaultValues: { ...job },
    onSubmit: async () => onSend?.(),
  });
  useEffect(
    () =>
      persistTanStackForm(form, {
        name: `job:${job.id}`,
        fields: FIELDS,
        storage,
      }).destroy,
    [form, job.id],
  );
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void form.handleSubmit().catch(() => {});
      }}
    >
      {FIELDS.map((name) => (
        <form.Field key={name} name={name}>
          {(field) => (
            <input
              aria-label={name}
              onChange={(event) => field.handleChange(event.target.value)}
              value={field.state.value}
            />
          )}
        </form.Field>
      ))}
      <form.Subscribe selector={(state) => state.isSubmitting}>
        {(isSubmitting) => <button disabled={isSubmitting}>Send</button>}
      </form.Subscribe>
    </form>
  );
}

interface PlainProps {
  onSend: () => Promise<void>;
}

/** As in the guide, without a storage. */
function HookPlain({ onSend }: PlainProps) {
  const form = useHookForm({ defaultValues: { text: "" } });
  useEffect(
    () => persistHookForm(form, { name: "plain", fields: ["text"] }).destroy,
    [form],
  );
  return (
    <form onSubmit={(event) => void form.handleSubmit(onSend)(event)}>
      <input {...form.register("text")} aria-label="text" />
      <button>Send</button>
    </form>
  );
}

function TanStackPlain({ onSend }: PlainProps) {
  const form = useTanStackForm({
    defaultValues: { text: "" },
    onSubmit: onSend,
  });
  useEffect(
    () =>
      persistTanStackForm(form, { name: "plain", fields: ["text"] }).destroy,
    [form],
  );
  return (
    <>
      <form.Field name="text">
        {(field) => (
          <input
            aria-label="text"
            onChange={(event) => field.handleChange(event.target.value)}
            value={field.state.value}
          />
        )}
      </form.Field>
      <button onClick={() => void form.handleSubmit()}>Send</button>
    </>
  );
}

beforeEach(() => {
  disk.clear();
  wait = 0;
});
afterEach(cleanup);

describe.each([
  ["useForm({ values })", HookValues],
  ["useForm() and reset", HookReset],
  ["useForm() of TanStack Form", TanStack],
] as const)("a draft with %s", (_, Form) => {
  const open = async (props: Props) => {
    const view = render(<Form {...props} />, { wrapper: StrictMode });
    await settle(wait + 5);
    const input = (name: string) => view.getByLabelText<HTMLInputElement>(name);
    return {
      ...view,
      button: () => view.getByRole<HTMLButtonElement>("button"),
      show: async (next: Props) => {
        view.rerender(<Form {...next} />);
        await settle(wait + 5);
      },
      type: async (name: string, value: string) => {
        fireEvent.change(input(name), { target: { value } });
        await settle();
      },
      value: (name: string) => input(name).value,
    };
  };

  it("comes back after the page was closed", async () => {
    const first = await open({ job: job(1) });
    await first.type("text", "Half a sent");
    first.unmount();
    const second = await open({ job: job(1) });
    expect(second.value("title")).toBe("Job 1");
    expect(second.value("text")).toBe("Half a sent");
  });

  it("isn't made by showing another record", async () => {
    const view = await open({ job: job(1) });
    await view.show({ job: job(2) });
    expect(view.value("title")).toBe("Job 2");
    view.unmount();
    await settle();
    expect(disk.size).toBe(0);
  });

  it("comes back in the next record, and the first change of it is saved", async () => {
    save(2, { title: "Draft 2", text: "Two" });
    const view = await open({ job: job(1) });
    await view.show({ job: job(2) });
    expect(view.value("title")).toBe("Draft 2");
    expect(view.value("text")).toBe("Two");
    await view.show({ job: job(3) });
    expect(view.value("title")).toBe("Job 3");
    await view.type("text", "Pasted");
    expect(saved(3)).toEqual({ title: "Job 3", text: "Pasted" });
    expect(saved(2)).toEqual({ title: "Draft 2", text: "Two" });
    expect(saved(1)).toBeUndefined();
  });

  it("isn't made by a newer version from the server", async () => {
    const view = await open({ job: job(1, "Version 1") });
    await view.show({ job: job(1, "Version 2") });
    expect(view.value("title")).toBe("Version 2");
    view.unmount();
    await settle();
    expect(disk.size).toBe(0);
  });

  it("is gone when the page closes while the form is on its way", async () => {
    const view = await open({ job: job(1), onSend: () => pause(20) });
    await view.type("text", "Dear team");
    fireEvent.click(view.button());
    await settle();
    view.unmount();
    expect(saved(1)?.text).toBe("Dear team");
    await settle(40);
    expect(saved(1)).toBeUndefined();
  });

  it("stays when the page closes and sending fails after that", async () => {
    const onSend = async () => {
      await pause(20);
      throw new Error("offline");
    };
    const view = await open({ job: job(1), onSend });
    await view.type("text", "Dear team");
    fireEvent.click(view.button());
    await settle();
    view.unmount();
    await settle(40);
    expect(saved(1)?.text).toBe("Dear team");
  });

  it.each([
    ["is over when it comes in while the form is sent", false],
    ["comes in after sending failed", true],
  ])("%s", async (__, isOffline) => {
    save(1, { title: "Job 1", text: "Old text" });
    wait = 30;
    const view = render(
      <Form
        job={job(1)}
        onSend={async () => {
          await pause(60);
          if (isOffline) throw new Error("offline");
        }}
      />,
    );
    const input = (name: string) => view.getByLabelText<HTMLInputElement>(name);
    await settle(2);
    fireEvent.change(input("title"), { target: { value: "New" } });
    fireEvent.click(view.getByRole("button"));
    await settle(45);
    expect(view.getByRole<HTMLButtonElement>("button").disabled).toBe(true);
    expect(saved(1)?.text).toBe("Old text");
    await settle(60);
    if (isOffline) {
      expect(input("title").value).toBe("New");
      expect(input("text").value).toBe("Old text");
      expect(saved(1)).toEqual({ title: "New", text: "Old text" });
    } else {
      expect(saved(1)).toBeUndefined();
      expect(input("text").value).toBe("");
    }
  });
});

describe.each([
  ["useForm({ values })", HookValues],
  ["useForm() and reset", HookReset],
  ["useForm() of TanStack Form", TanStack],
] as const)("a form that was closed while it was sent, with %s", (_, Form) => {
  const input = (view: ReturnType<typeof render>, name: string) =>
    view.getByLabelText<HTMLInputElement>(name);
  const sendAndClose = async (isOffline: boolean) => {
    const onSend = async () => {
      await pause(30);
      if (isOffline) throw new Error("offline");
    };
    const view = render(<Form job={job(1)} onSend={onSend} />);
    await settle();
    fireEvent.change(input(view, "text"), { target: { value: "First" } });
    fireEvent.click(view.getByRole("button"));
    await settle();
    view.unmount();
  };

  it.each([false, true])(
    "leaves a newer draft alone, also when sending failed: %s",
    async (isOffline) => {
      await sendAndClose(isOffline);
      const again = render(<Form job={job(1)} />);
      await settle();
      fireEvent.change(input(again, "text"), { target: { value: "Second" } });
      await settle(60);
      expect(saved(1)?.text).toBe("Second");
      expect(input(again, "text").value).toBe("Second");
    },
  );

  // React Hook Form doesn't tell how a send ended once the form was reset. Then the draft
  // stays, and `key={job.id}` avoids the question.
  const tells = Form === TanStack;
  it.each([
    ["is kept when that failed", true, "Long edit"],
    [
      tells ? "is gone when that went well" : "is kept, as nobody can tell",
      false,
      tells ? undefined : "Long edit",
    ],
  ])(
    "and the next record was opened: the first draft %s",
    async (__, isOffline, expected) => {
      const onSend = async () => {
        await pause(30);
        if (isOffline) throw new Error("offline");
      };
      const view = render(<Form job={job(1)} onSend={onSend} />);
      await settle();
      fireEvent.change(input(view, "text"), { target: { value: "Long edit" } });
      fireEvent.click(view.getByRole("button"));
      await settle();
      view.rerender(<Form job={job(2)} onSend={onSend} />);
      await settle(60);
      expect(saved(1)?.text).toBe(expected);
      expect(saved(2)).toBeUndefined();
    },
  );
});

describe("a draft", () => {
  it("isn't made or lost by a form without fields on the page", async () => {
    save(2, { title: "Job 2", text: "Draft of 2" });
    function Preview({ job, isEditing }: { job: Job; isEditing: boolean }) {
      const form = useTanStackForm({ defaultValues: job });
      useEffect(
        () =>
          persistTanStackForm(form, {
            name: `job:${job.id}`,
            fields: FIELDS,
            storage,
          }).destroy,
        [form, job.id],
      );
      return isEditing ? (
        <form.Field name="text">
          {(field) => <output>{field.state.value}</output>}
        </form.Field>
      ) : (
        <p>{job.title}</p>
      );
    }
    const view = render(<Preview isEditing={false} job={job(1)} />);
    await settle();
    view.rerender(<Preview isEditing={false} job={job(2)} />);
    await settle();
    expect(saved(1)).toBeUndefined();
    expect(saved(2)?.text).toBe("Draft of 2");
    view.rerender(<Preview isEditing job={job(2)} />);
    await settle();
    expect(view.getByRole("status").textContent).toBe("Draft of 2");
    expect(saved(1)).toBeUndefined();
  });

  it("comes back when the reset to the next record runs after it started", async () => {
    save(2, { title: "Job 2", text: "Draft of 2" });
    function Late({ job }: { job: Job }) {
      const form = useHookForm({ defaultValues: job });
      useEffect(
        () =>
          persistHookForm(form, {
            name: `job:${job.id}`,
            fields: FIELDS,
            storage,
          }).destroy,
        [form, job.id],
      );
      useEffect(() => form.reset(job), [form, job]);
      return <input {...form.register("text")} aria-label="text" />;
    }
    const first = job(1);
    const view = render(<Late job={first} />);
    await settle();
    fireEvent.change(view.getByLabelText("text"), {
      target: { value: "Edit of 1" },
    });
    await settle();
    view.rerender(<Late job={job(2)} />);
    await settle();
    expect(view.getByLabelText<HTMLInputElement>("text").value).toBe(
      "Draft of 2",
    );
    expect(saved(1)?.text).toBe("Edit of 1");
  });

  it("takes a newer version from the server while somebody writes", async () => {
    const view = render(<TanStack job={job(1, "Version 1")} />);
    await settle();
    const text = () => view.getByLabelText<HTMLInputElement>("text");
    fireEvent.change(text(), { target: { value: "Typing" } });
    await settle();
    view.rerender(<TanStack job={job(1, "Version 2")} />);
    await settle();
    fireEvent.change(text(), { target: { value: "Typing, and a long paste" } });
    await settle();
    expect(saved(1)?.text).toBe("Typing, and a long paste");
  });

  it("is gone after a reset, also when the default values changed before", async () => {
    const form = createFormControl({
      defaultValues: { title: "v1", text: "" },
    });
    persistHookForm(form, { name: "job:1", fields: FIELDS, storage });
    await settle();
    form.setValue("text", "Typing");
    form.reset({ title: "v2", text: "" });
    form.setValue("text", "Again");
    await settle();
    expect(saved(1)).toEqual({ title: "v2", text: "Again" });
    form.reset();
    await settle();
    expect(saved(1)).toBeUndefined();
  });

  it.each([
    ["React Hook Form", HookPlain],
    ["TanStack Form", TanStackPlain],
  ])(
    "in the default storage is gone when the page closed while it was sent, with %s",
    async (_, Form) => {
      localStorage.clear();
      const view = render(<Form onSend={() => pause(20)} />);
      await settle();
      fireEvent.change(view.getByLabelText("text"), {
        target: { value: "Dear team" },
      });
      await settle();
      expect(localStorage.getItem("plain")).toContain("Dear team");
      fireEvent.click(view.getByRole("button"));
      await settle();
      view.unmount();
      expect(localStorage.getItem("plain")).toContain("Dear team");
      await settle(40);
      expect(localStorage.getItem("plain")).toBeNull();
    },
  );

  it("is gone when it was sent and closed before a slow storage answered", async () => {
    save(1, { title: "Job 1", text: "Old text" });
    wait = 30;
    const view = render(<TanStack job={job(1)} onSend={() => pause(10)} />);
    fireEvent.change(view.getByLabelText("title"), { target: { value: "Hi" } });
    fireEvent.click(view.getByRole("button"));
    await settle(2);
    view.unmount();
    await settle(120);
    expect(saved(1)).toBeUndefined();
  });

  it("is gone when it was sent after the effect ran again", async () => {
    function Again({ run }: { run: number }) {
      const form = useHookForm({ defaultValues: { title: "", text: "" } });
      useEffect(
        () =>
          persistHookForm(form, { name: "job:1", fields: FIELDS, storage })
            .destroy,
        [form, run],
      );
      return (
        <form onSubmit={(event) => void form.handleSubmit(() => {})(event)}>
          <input {...form.register("text")} aria-label="text" />
          <button>Send</button>
        </form>
      );
    }
    const view = render(<Again run={1} />);
    await settle();
    fireEvent.change(view.getByLabelText("text"), { target: { value: "Ada" } });
    await settle();
    view.rerender(<Again run={2} />);
    await settle();
    expect(saved(1)?.text).toBe("Ada");
    fireEvent.click(view.getByRole("button"));
    await settle();
    expect(saved(1)).toBeUndefined();
  });

  it("stays when the server answers a refetch in the middle of a send that fails", async () => {
    const onSend = async () => {
      await pause(20);
      throw new Error("offline");
    };
    function Refetch({ version }: { version: number }) {
      const form = useHookForm({
        values: { title: "", text: "", version },
        resetOptions: { keepDirtyValues: true },
      });
      void form.formState.dirtyFields;
      useEffect(
        () =>
          persistHookForm(form, { name: "job:1", fields: FIELDS, storage })
            .destroy,
        [form],
      );
      const send = form.handleSubmit(onSend);
      return (
        <form onSubmit={(event) => void send(event).catch(() => {})}>
          <input {...form.register("text")} aria-label="text" />
          <button>Send</button>
        </form>
      );
    }
    const view = render(<Refetch version={1} />);
    await settle();
    fireEvent.change(view.getByLabelText("text"), {
      target: { value: "Long text" },
    });
    await settle();
    fireEvent.click(view.getByRole("button"));
    await settle(2);
    view.rerender(<Refetch version={2} />);
    await settle(50);
    expect(view.getByLabelText<HTMLInputElement>("text").value).toBe(
      "Long text",
    );
    expect(saved(1)?.text).toBe("Long text");
  });

  it("with a list of another kind isn't taken for the one that was sent", async () => {
    const make = () =>
      createFormControl<{ tags: Set<string> }>({
        defaultValues: { tags: new Set() },
      });
    const options = { name: "job:1", fields: ["tags"], storage } as const;
    const first = make();
    const draft = persistHookForm(first, options);
    await settle();
    first.setValue("tags", new Set(["a"]));
    const sending = first.handleSubmit(() => pause(20))();
    await settle();
    draft.destroy();
    const second = make();
    persistHookForm(second, options);
    await settle();
    second.setValue("tags", new Set(["b", "c"]));
    await sending;
    await settle(20);
    expect((saved(1) as { tags?: Set<string> } | undefined)?.tags).toEqual(
      new Set(["b", "c"]),
    );
  });

  it.each([true, false])(
    "tells when a slow storage has answered, with a saved draft: %s",
    async (hasDraft) => {
      if (hasDraft) save(1, { title: "", text: "Saved" });
      wait = 30;
      function Guide() {
        const [isLoaded, setIsLoaded] = useState(false);
        const form = useHookForm({ defaultValues: { title: "", text: "" } });
        useEffect(() => {
          const draft = persistHookForm(form, {
            name: "job:1",
            fields: FIELDS,
            storage,
          });
          draft.onFinishHydration(() => setIsLoaded(true));
          return draft.destroy;
        }, [form]);
        return (
          <>
            <input {...form.register("text")} aria-label="text" />
            {form.formState.isDirty && isLoaded && (
              <button onClick={() => form.reset()}>Start over</button>
            )}
          </>
        );
      }
      const view = render(<Guide />, { wrapper: StrictMode });
      const text = view.getByLabelText<HTMLInputElement>("text");
      if (!hasDraft) fireEvent.change(text, { target: { value: "Typed" } });
      expect(view.queryByRole("button")).toBeNull();
      await settle(80);
      expect(text.value).toBe(hasDraft ? "Saved" : "Typed");
      fireEvent.click(view.getByRole("button"));
      await settle(80);
      expect(text.value).toBe("");
      expect(saved(1)).toBeUndefined();
    },
  );

  it("doesn't replace what somebody wrote when it starts again under another name", async () => {
    save(1, { title: "Old draft", text: "" });
    const form = createFormControl<{ title: string | null; text: string }>({
      defaultValues: { title: null, text: "" },
    });
    persistHookForm(form, { name: "guest", fields: FIELDS, storage });
    await settle();
    form.setValue("title", "Typed now");
    await settle();
    persistHookForm(form, { name: "job:1", fields: FIELDS, storage });
    await settle();
    expect(form.getValues("title")).toBe("Typed now");
  });

  it("is over when the form was sent before the storage answered", async () => {
    save(1, { title: "Job 1", text: "Old text" });
    wait = 40;
    const view = render(<HookValues job={job(1)} onSend={() => {}} />);
    fireEvent.change(view.getByLabelText("title"), {
      target: { value: "New" },
    });
    fireEvent.click(view.getByRole("button"));
    await settle(80);
    expect(view.getByLabelText<HTMLInputElement>("text").value).toBe("");
    expect(saved(1)).toBeUndefined();
  });

  it("can be sent when an empty field was a mistake from the start", async () => {
    save(1, { title: "Draft", text: "" });
    let sent = 0;
    const required = ({ value }: { value: string }) =>
      value ? undefined : "required";
    function Required() {
      const form = useTanStackForm({
        defaultValues: { title: "", text: "" },
        onSubmit: () => void sent++,
      });
      useEffect(
        () =>
          persistTanStackForm(form, { name: "job:1", fields: FIELDS, storage })
            .destroy,
        [form],
      );
      return (
        <>
          <form.Field
            name="title"
            validators={{ onChange: required, onMount: required }}
          >
            {(field) => <output>{field.state.value}</output>}
          </form.Field>
          <button onClick={() => void form.handleSubmit()}>Send</button>
        </>
      );
    }
    const view = render(<Required />);
    await settle();
    expect(view.getByRole("status").textContent).toBe("Draft");
    fireEvent.click(view.getByRole("button"));
    await settle();
    expect(sent).toBe(1);
    expect(saved(1)).toBeUndefined();
  });

  it("keeps the rest when a form has no default values", async () => {
    save(1, { title: "Draft", text: "Long old text" });
    wait = 20;
    function Bare() {
      const form = useHookForm<{ title: string; text: string }>();
      useEffect(
        () =>
          persistHookForm(form, { name: "job:1", fields: FIELDS, storage })
            .destroy,
        [form],
      );
      return (
        <>
          <input {...form.register("title")} aria-label="title" />
          <input {...form.register("text")} aria-label="text" />
        </>
      );
    }
    const view = render(<Bare />);
    fireEvent.change(view.getByLabelText("title"), { target: { value: "T" } });
    await settle(40);
    expect(saved(1)).toEqual({ title: "T", text: "Long old text" });
    fireEvent.change(view.getByLabelText("title"), { target: { value: "" } });
    fireEvent.change(view.getByLabelText("text"), { target: { value: "" } });
    await settle();
    expect(saved(1)).toBeUndefined();
  });

  it("keeps what was typed before it started", async () => {
    save(1, { title: "Old", text: "Old text" });
    const hook = createFormControl({ defaultValues: { title: "", text: "" } });
    hook.setValue("title", "Typed first");
    persistHookForm(hook, { name: "job:1", fields: FIELDS, storage });
    await settle();
    expect(hook.getValues()).toEqual({
      title: "Typed first",
      text: "Old text",
    });
  });

  it.each(["React Hook Form", "TanStack Form"])(
    "ends in %s when the app saves by itself and resets to that",
    async (library) => {
      const defaults = { title: "", text: "", secret: "" };
      const options = { name: "job:1", fields: FIELDS, storage };
      if (library === "React Hook Form") {
        const form = createFormControl({ defaultValues: defaults });
        persistHookForm(form, options);
        await settle();
        form.setValue("title", "Ada");
        await settle();
        expect(saved(1)?.title).toBe("Ada");
        form.reset(form.getValues());
      } else {
        const form = new FormApi({ defaultValues: defaults });
        form.mount();
        persistTanStackForm(form, options);
        await settle();
        form.setFieldValue("title", "Ada");
        await settle();
        expect(saved(1)?.title).toBe("Ada");
        form.reset({ ...form.state.values });
      }
      await settle();
      expect(saved(1)).toBeUndefined();
    },
  );

  it("remembers that a field was cleared", async () => {
    const make = () =>
      createFormControl<{ title?: string | null; text: string }>({
        defaultValues: { title: "2024", text: "" },
      });
    const form = make();
    persistHookForm(form, { name: "job:1", fields: FIELDS, storage });
    await settle();
    form.setValue("title", undefined);
    await settle();
    const next = make();
    persistHookForm(next, { name: "job:1", fields: FIELDS, storage });
    await settle();
    expect(next.getValues("title")).toBeNull();
  });
});

describe("the next user of a form on the page", () => {
  type Draft = ReturnType<typeof persistHookForm<{ title: string }, "title">>;
  let draft: Draft;
  let reset: () => void;
  const options = { name: "job:1", fields: ["title"] as const, storage };

  function HookForm() {
    // No default values: a field that nobody has written in holds nothing.
    const form = useHookForm<{ title: string; code: string }>();
    useEffect(() => {
      reset = () => form.reset({ title: "", code: "" });
      draft = persistHookForm(form, options) as Draft;
      return draft.destroy;
    }, [form]);
    return (
      <form>
        <input {...form.register("title")} aria-label="title" />
        <input {...form.register("code")} aria-label="code" />
      </form>
    );
  }
  function StackForm() {
    const form = useTanStackForm({
      defaultValues: {} as { title: string; code: string },
    });
    useEffect(() => {
      reset = () => form.reset();
      draft = persistTanStackForm(form, options) as Draft;
      return draft.destroy;
    }, [form]);
    return (["title", "code"] as const).map((name) => (
      <form.Field key={name} name={name}>
        {(field) => (
          <input
            aria-label={name}
            value={field.state.value ?? ""}
            onChange={(event) => field.handleChange(event.target.value)}
          />
        )}
      </form.Field>
    ));
  }

  it.each([
    ["React Hook Form", HookForm],
    ["TanStack Form", StackForm],
  ])("finds nothing of the last one in %s", async (_, Form) => {
    save(2, { title: "by b" });
    const page = render(<Form />);
    await settle();
    const text = (label: string) =>
      (page.getByLabelText(label) as HTMLInputElement).value;
    const write = (label: string, value: string) =>
      fireEvent.change(page.getByLabelText(label), { target: { value } });
    write("title", "by a");
    write("code", "of a");
    await settle();
    await act(() => draft.switchTo("job:3", reset));
    await settle();
    expect([text("title"), text("code")]).toEqual(["", ""]);
    expect(disk.has("job:3")).toBe(false);
    await act(() => draft.switchTo("job:2", reset));
    await settle();
    expect([text("title"), text("code")]).toEqual(["by b", ""]);
    write("title", "by b, too");
    await settle();
    expect(saved(2)).toEqual({ title: "by b, too" });
    expect(saved(1)).toEqual({ title: "by a" });
  });
});
