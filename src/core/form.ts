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
  /** The defaults of the form. Ahead of `defaults` while `elsewhere` is set. */
  let newest = defaults;
  let sentCount = start.sent;
  let sending: Draft | undefined;
  let sent: Draft | undefined;
  /** What the form shows after it moved on from an unsent draft. */
  let elsewhere: Draft | undefined;

  const isWorthSaving = (values: Draft): boolean =>
    !isSame(values, defaults) && !isSame(values, sent);

  /** Returns whether there is something to save or to forget. */
  const follow = (next: FormSnapshot<TValues>): boolean => {
    const values = pick(next.values);
    const isSending = next.isSubmitting || sending !== undefined;
    if (next.isSubmitting) {
      sending ??= values;
    } else {
      if (next.sent !== sentCount) {
        sent = next.sent > 0 ? (sending ?? values) : undefined;
        sentCount = next.sent;
      }
      sending = undefined;
    }

    const nextDefaults = pick(next.defaults);
    if (!isSame(nextDefaults, newest)) {
      newest = nextDefaults;
      if (!isSending && isWorthSaving(draft)) {
        // It shows something else now, such as the next record of a list. The draft stays
        // as it was, until somebody writes again.
        elsewhere = values;
      }
    }
    if (elsewhere && isSame(values, elsewhere)) return false;
    elsewhere = undefined;
    defaults = newest;
    draft = values;
    return true;
  };

  return persistSource<Draft>(
    {
      getState: () => draft,
      setState: (updater) => form.write(updater(draft) as Partial<TValues>),
      subscribe: (listener) => ({
        unsubscribe: form.subscribe((next) => {
          if (follow(next)) listener();
        }),
      }),
    },
    {
      ...options,
      skipPersist: (values) => !isWorthSaving(values),
      merge: (saved, values) => {
        const merged = { ...values };
        for (const field of fields) {
          const value = (saved as Partial<Draft> | null)?.[field];
          // Whoever wrote while the storage was still answering keeps that.
          if (value !== undefined && isSame(values[field], defaults[field])) {
            merged[field] = value;
          }
        }
        return merged;
      },
    },
  );
}
