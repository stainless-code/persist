// TanStack Form source adapter — peer `@tanstack/form-core` >=1.0.0.
import type { FormSnapshot, PersistFormOptions } from "../../core/form";
import { persistFormSource } from "../../core/form";
import type { PersistApi } from "../../core/persist-core";

export type { PersistFormOptions } from "../../core/form";

/** The part of `useForm()` and `new FormApi()` that a draft needs. */
export interface TanStackForm<TValues> {
  options: { defaultValues?: TValues };
  state: {
    values: TValues;
    isSubmitting: boolean;
    isSubmitSuccessful: boolean;
    submissionAttempts: number;
  };
  store: {
    /** Newer versions return an object, older ones the function itself. */
    subscribe: (
      listener: () => void,
    ) => { unsubscribe: () => void } | (() => void);
  };
  // oxlint-disable-next-line typescript/no-explicit-any -- the type of a field name depends on all of the form
  setFieldValue: (field: any, value: any, options: typeof QUIET) => void;
}

/** Nobody has visited these fields yet: no mistakes to show, and nothing to react to. */
const QUIET = {
  dontRunListeners: true,
  dontUpdateMeta: true,
  dontValidate: true,
};

/**
 * Keep a half-written form. It is saved while it differs from its default values, and
 * forgotten once it was sent or reset.
 *
 * @example
 * ```ts
 * import { useForm } from "@tanstack/react-form";
 * import { persistForm } from "@stainless-code/persist/sources/tanstack-form";
 * const form = useForm({ defaultValues: { name: "", letter: "" } });
 * useEffect(
 *   () => persistForm(form, { name: "application", fields: ["name", "letter"] }).destroy,
 *   [form],
 * );
 * ```
 */
export function persistForm<TValues, TField extends keyof TValues & string>(
  form: TanStackForm<TValues>,
  options: PersistFormOptions<TValues, TField>,
): PersistApi<Pick<TValues, TField>> {
  const read = (): FormSnapshot<TValues> => ({
    values: form.state.values,
    defaults: form.options.defaultValues ?? {},
    isSubmitting: form.state.isSubmitting,
    sent: form.state.isSubmitSuccessful ? form.state.submissionAttempts : 0,
  });
  return persistFormSource<TValues, TField>(
    {
      read,
      write: (values) => {
        for (const field of options.fields) {
          if (values[field] !== undefined) {
            form.setFieldValue(field, values[field], QUIET);
          }
        }
      },
      subscribe: (listener) => {
        const stop = form.store.subscribe(() => listener(read()));
        return typeof stop === "function" ? stop : stop.unsubscribe;
      },
    },
    options,
  );
}
