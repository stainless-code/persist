// TanStack Form source adapter — peer `@tanstack/form-core` >=1.0.0.
import type { FormSnapshot, PersistFormOptions } from "../../core/form";
import { persistFormSource } from "../../core/form";
import type { PersistApi } from "../../core/persist-core";

export type { PersistFormOptions } from "../../core/form";

/** The part of `useForm()` and `new FormApi()` that a draft needs. */
export interface TanStackForm<TValues> {
  options: { defaultValues?: TValues };
  /** Older versions stop `store` when the form leaves the page, also while it is sent. */
  baseStore: {
    state: {
      values: TValues;
      isSubmitting: boolean;
      isSubmitSuccessful: boolean;
      submissionAttempts: number;
      fieldMetaBase: object;
    };
    /** Newer versions return an object, older ones the function itself. */
    subscribe: (
      listener: () => void,
    ) => { unsubscribe: () => void } | (() => void);
  };
  /* oxlint-disable typescript/no-explicit-any -- these types depend on all of the form */
  getFieldInfo: (field: any) => {
    instance: { form: { options: any } } | null;
  };
  setFieldMeta: (field: any, updater: (meta: any) => any) => void;
  setFieldValue: (field: any, value: any, options: typeof QUIET) => void;
  reset: () => void;
  /* oxlint-enable typescript/no-explicit-any */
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
  /**
   * In React, `form` is a copy with the options of the first render. A field knows the real
   * form. As long as there is none, nobody can tell which record the form is about.
   */
  let real: Pick<TanStackForm<TValues>, "options"> | undefined =
    Object.getPrototypeOf(form) === Object.prototype ? undefined : form;
  const defaults = (): Partial<TValues> | undefined => {
    for (const field of Object.keys(form.baseStore.state.fieldMetaBase)) {
      if (real) break;
      real = form.getFieldInfo(field).instance?.form;
    }
    return real && (real.options.defaultValues ?? {});
  };
  const read = (): FormSnapshot<TValues> => ({
    values: form.baseStore.state.values,
    defaults: defaults(),
    isSubmitting: form.baseStore.state.isSubmitting,
    // After a reset on its way, it counts from 0 again.
    sent: form.baseStore.state.isSubmitSuccessful
      ? form.baseStore.state.submissionAttempts || 1
      : 0,
    isNew: form.baseStore.state.submissionAttempts === 0,
  });
  /** An empty field may be a mistake from the start. It isn't empty now. */
  const forgetFirstMistake = (field: string): void => {
    for (const name of Object.keys(form.baseStore.state.fieldMetaBase)) {
      if (name !== field && !/^[.[]/.test(name.slice(field.length))) continue;
      if (!name.startsWith(field)) continue;
      form.setFieldMeta(name, (meta) => ({
        ...meta,
        errorMap: { ...meta?.errorMap, onMount: undefined },
      }));
    }
  };
  return persistFormSource<TValues, TField>(
    {
      read,
      tellsAfterReset: true,
      write: (values) => {
        for (const field of options.fields) {
          if (
            values[field] !== undefined &&
            !Object.is(values[field], form.baseStore.state.values[field])
          ) {
            form.setFieldValue(field, values[field], QUIET);
            forgetFirstMistake(field);
          }
        }
      },
      reset: () => form.reset(),
      subscribe: (listener) => {
        const stop = form.baseStore.subscribe(() => listener(read()));
        return typeof stop === "function" ? stop : stop.unsubscribe;
      },
    },
    options,
  );
}
