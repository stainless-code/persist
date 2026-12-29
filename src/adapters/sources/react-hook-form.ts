// React Hook Form source adapter — peer `react-hook-form` >=7.61.0.
import type {
  FieldValues,
  UseFormReturn,
  UseFormSubscribe,
} from "react-hook-form";

import type { FormSnapshot, PersistFormOptions } from "../../core/form";
import { persistFormSource } from "../../core/form";
import type { PersistApi } from "../../core/persist-core";

export type { PersistFormOptions } from "../../core/form";

/** The part of `useForm()` and `createFormControl()` that a draft needs. */
export type HookForm<TValues extends FieldValues> = Pick<
  UseFormReturn<TValues>,
  "getValues" | "reset" | "subscribe"
> & { control: { _defaultValues: unknown; _formValues: unknown } };

type HookFormState<TValues extends FieldValues> = Partial<
  Parameters<Parameters<UseFormSubscribe<TValues>>[0]["callback"]>[0]
>;

const ASK = { values: true, isSubmitting: true, isSubmitSuccessful: true };

/** Only the values change. What the form knows about visits and mistakes stays. */
const KEEP = {
  keepDefaultValues: true,
  keepErrors: true,
  keepIsSubmitted: true,
  keepSubmitCount: true,
  keepTouched: true,
};

/**
 * Keep a half-written form. It is saved while it differs from its default values, and
 * forgotten once it was sent or reset.
 *
 * @example
 * ```ts
 * import { useForm } from "react-hook-form";
 * import { persistForm } from "@stainless-code/persist/sources/react-hook-form";
 * const form = useForm({ defaultValues: { name: "", letter: "" } });
 * useEffect(
 *   () => persistForm(form, { name: "application", fields: ["name", "letter"] }).destroy,
 *   [form],
 * );
 * ```
 */
export function persistForm<
  TValues extends FieldValues,
  TField extends keyof TValues & string,
>(
  form: HookForm<TValues>,
  options: PersistFormOptions<TValues, TField>,
): PersistApi<Pick<TValues, TField>> {
  /** `getValues` tells the default values as long as no field is there. */
  const now = (): TValues => ({
    ...form.getValues(),
    ...(form.control._formValues as Partial<TValues>),
  });
  const read = (state: HookFormState<TValues> = {}): FormSnapshot<TValues> => ({
    values: state.values ?? now(),
    // `formState.defaultValues` is the one of the last render, so it may be of the last record.
    defaults: form.control._defaultValues as Partial<TValues>,
    isSubmitting: state.isSubmitting ?? false,
    sent: state.isSubmitSuccessful ? (state.submitCount ?? 1) : 0,
    isNew: !state.submitCount,
  });
  return persistFormSource<TValues, TField>(
    {
      read,
      tellsAfterReset: false,
      write: (values) => form.reset({ ...now(), ...values }, KEEP),
      reset: () => form.reset(),
      subscribe: (listener) =>
        form.subscribe({
          formState: ASK,
          callback: (state) => listener(read(state)),
        }),
    },
    options,
  );
}
