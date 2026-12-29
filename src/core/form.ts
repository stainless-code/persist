import type { PersistApi, PersistOptions } from "./persist-core";
import { persistSource } from "./persist-core";

/** What a form says about itself, whatever library made it. */
export interface FormSnapshot<TValues> {
  values: Partial<TValues>;
  defaults: Partial<TValues>;
  isSubmitting: boolean;
  /** Changes with each time it was sent well. 0 when the last time failed, or after a reset. */
  sent: number;
}

export interface FormSource<TValues> {
  read: () => FormSnapshot<TValues>;
  /** Puts back what was saved. It has to call the listener of `subscribe`. */
  write: (values: Partial<TValues>) => void;
  subscribe: (
    listener: (snapshot: FormSnapshot<TValues>) => void,
  ) => () => void;
}

/** {@link PersistOptions} without the parts that a draft decides itself. */
export interface PersistFormOptions<
  TValues,
  TField extends keyof TValues & string,
> extends Omit<
  PersistOptions<Pick<TValues, TField>>,
  "partialize" | "merge" | "skipPersist"
> {
  /**
   * The fields to save, by their name at the top level of the form. Required, so that a
   * password or a card number is never saved by accident.
   */
  fields: readonly TField[];
}

type Bag = Record<string, unknown>;

/** Lists and plain objects. The rest, such as a file, is one value. */
const hasParts = (value: unknown): value is Bag => {
  if (typeof value !== "object" || value === null) return false;
  const kind: unknown = Object.getPrototypeOf(value);
  return kind === Object.prototype || kind === Array.prototype || kind === null;
};

/** Forms change nested values in place, and a draft has to remember what was there. */
const copy = <T>(value: T): T => {
  if (Array.isArray(value)) return value.map(copy) as T;
  if (!hasParts(value)) return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, part]) => [key, copy(part)]),
  ) as T;
};

const isSame = (a: unknown, b: unknown): boolean => {
  if (a instanceof Date && b instanceof Date) {
    return Object.is(a.getTime(), b.getTime());
  }
  if (!hasParts(a) || !hasParts(b)) return Object.is(a, b);
  const keys = Object.keys(a);
  return (
    Array.isArray(a) === Array.isArray(b) &&
    keys.length === Object.keys(b).length &&
    keys.every((key) => Object.hasOwn(b, key) && isSame(a[key], b[key]))
  );
};

/**
 * Saves a form while it differs from its defaults, and forgets it once it was sent or
 * reset. The form stays the owner of its values.
 */
export function persistFormSource<
  TValues,
  TField extends keyof TValues & string,
>(
  form: FormSource<TValues>,
  { fields, ...options }: PersistFormOptions<TValues, TField>,
): PersistApi<Pick<TValues, TField>> {
  type Draft = Pick<TValues, TField>;
  const pick = (values: Partial<TValues>): Draft =>
    copy(
      Object.fromEntries(
        fields
          .filter((field) => values[field] !== undefined)
          .map((field) => [field, values[field]]),
      ),
    ) as Draft;

  const start = form.read();
  let draft = pick(start.values);
  let defaults = pick(start.defaults);
  /** All default values of the form, since two records can be the same in what is saved. */
  let record = copy(start.defaults);
  let sentCount = start.sent;
  /** What is on its way, and whether it was changed since. */
  let sending: { values: Draft; isChanged: boolean } | undefined;
  let sent: Draft | undefined;
  /** What the form shows after it moved on from an unsent draft. */
  let elsewhere: Draft | undefined;
  let isLoading = false;
  let isDetached = false;
  /** The fields that somebody changed while the storage was answering. */
  const changed = new Set<TField>();

  const isWorthSaving = (values: Draft): boolean =>
    !isSame(values, defaults) && !isSame(values, sent);

  /** Remembers what was sent. */
  const followSending = (
    { isSubmitting, sent: count }: FormSnapshot<TValues>,
    values: Draft,
  ): void => {
    if (isSubmitting) {
      sending ??= { values, isChanged: false };
      sending.isChanged ||= !isSame(values, sending.values);
      return;
    }
    if (count !== sentCount) {
      sentCount = count;
      // With a change on the way, nobody can tell which text arrived. So it stays.
      sent =
        count > 0 && sending && !sending.isChanged ? sending.values : undefined;
    }
    sending = undefined;
  };

  /** Returns whether there is something to save or to forget. */
  const follow = (next: FormSnapshot<TValues>): boolean => {
    const values = pick(next.values);
    const isSending = next.isSubmitting || sending !== undefined;
    followSending(next, values);

    if (!isSame(next.defaults, record)) {
      record = copy(next.defaults);
      if (!isSending && isWorthSaving(draft)) {
        // It shows something else now, such as the next record of a list. The draft stays
        // as it was, until somebody writes again.
        elsewhere = values;
      }
    }
    if (elsewhere && isSame(values, elsewhere)) return false;
    elsewhere = undefined;
    defaults = pick(record);
    if (isLoading) {
      for (const field of fields) {
        if (!isSame(values[field], draft[field])) changed.add(field);
      }
    }
    draft = values;
    return true;
  };

  const api = persistSource<Draft>(
    {
      getState: () => draft,
      setState: (updater) => {
        const next = updater(draft);
        if (elsewhere || isDetached) draft = next;
        else form.write(next as Partial<TValues>);
      },
      subscribe: (listener) => ({
        unsubscribe: form.subscribe((next) => {
          if (!isDetached && follow(next)) listener();
        }),
      }),
    },
    {
      ...options,
      skipPersist: (values) => !isWorthSaving(values),
      onRehydrateStorage: (values) => {
        if (!isLoading) changed.clear();
        isLoading = true;
        const done = options.onRehydrateStorage?.(values);
        return (...result) => {
          isLoading = false;
          done?.(...result);
        };
      },
      merge: (saved, values) => {
        const merged = { ...values };
        for (const field of fields) {
          const value = (saved as Partial<Draft> | null)?.[field];
          const isUntouched =
            !changed.has(field) && isSame(values[field], defaults[field]);
          if (value !== undefined && isUntouched) merged[field] = value;
        }
        return merged;
      },
    },
  );

  return {
    ...api,
    destroy: () => {
      if (isDetached) return;
      isDetached = true;
      // Written before the storage answered: it has to wait for the rest of the draft, or
      // it would replace that.
      if (isLoading && changed.size > 0) void api.flush().then(api.destroy);
      else api.destroy();
    },
  };
}
