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
> & { formState?: { defaultValues?: unknown } };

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
  const read = (
    state: HookFormState<TValues> = {},
    defaults = state.defaultValues ?? form.formState?.defaultValues,
  ): FormSnapshot<TValues> => ({
    values: state.values ?? form.getValues(),
    defaults: (defaults ?? form.getValues()) as Partial<TValues>,
    isSubmitting: state.isSubmitting ?? false,
    sent: state.isSubmitSuccessful ? (state.submitCount ?? 1) : 0,
  });
  return persistFormSource<TValues, TField>(
    {
      read,
      write: (values) => form.reset({ ...form.getValues(), ...values }, KEEP),
      subscribe: (listener) =>
        form.subscribe({
          formState: ASK,
          callback: (state) => listener(read(state)),
        }),
    },
    options,
  );
}
