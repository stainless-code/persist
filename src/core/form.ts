import type {
  PersistApi,
  PersistOptions,
  PersistStorage,
} from "./persist-core";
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

/** {@link PersistOptions} without the parts that a draft decides itself, and without other tabs. */
export interface PersistFormOptions<
  TValues,
  TField extends keyof TValues & string,
> extends Omit<
  PersistOptions<Pick<TValues, TField>>,
  | "partialize"
  | "merge"
  | "skipPersist"
  | "storage"
  | "crossTab"
  | "crossTabEventTarget"
  | "onCrossTabRemove"
> {
  /**
   * The fields to save, by their name at the top level of the form. Required, so that a
   * password or a card number is never saved by accident.
   */
  fields: readonly TField[];
  /**
   * Where the draft is saved.
   * @default JSON in `localStorage`
   */
  // oxlint-disable-next-line typescript/no-explicit-any -- a storage made without a type argument has to fit
  storage?: PersistStorage<any>;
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

/** What a field without a default value holds before somebody writes. */
const isBlank = (value: unknown): boolean =>
  value === undefined || value === null || value === "" || value === false;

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
      Object.fromEntries(fields.map((field) => [field, values[field]])),
    ) as Draft;
  /** A list box without a default value starts with its first entry. */
  const basesOf = ({ defaults, values }: FormSnapshot<TValues>): Draft =>
    pick(
      Object.fromEntries(
        fields.map((field) => [
          field,
          defaults[field] ??
            (isBlank(values[field]) ? undefined : values[field]),
        ]),
      ) as Partial<TValues>,
    );

  const start = form.read();
  let draft = pick(start.values);
  /** The form where nobody has written. */
  let base = basesOf(start);
  /** All of the form, since two records can be the same in what is saved. */
  let record = copy(start.defaults);
  let shown = copy(start.values);
  let sentCount = start.sent;
  /** What is on its way, and whether it was changed since. */
  let sending: { values: Draft; isChanged: boolean } | undefined;
  let sent: Draft | undefined;
  /** What the form shows after it moved on from an unsent draft. */
  let elsewhere: Draft | undefined;
  /** A saved draft that came in while the form was on its way. */
  let late: Draft | undefined;
  let isLoading = false;
  /** Sent before the storage answered, so what it brings is over. */
  let isOver = false;
  let isEnding = false;
  let isDetached = false;
  /** The fields that somebody changed while the storage was answering. */
  const changed = new Set<TField>();

  const isUntouched = (values: Draft, field: TField): boolean =>
    isSame(values[field], base[field]) ||
    (base[field] === undefined && isBlank(values[field]));
  const isWorthSaving = (values: Draft): boolean =>
    !fields.every((field) => isUntouched(values, field)) &&
    !isSame(values, sent);

  /** Returns how a send ended, if one did. */
  const followSending = (
    { isSubmitting, sent: count }: FormSnapshot<TValues>,
    values: Draft,
  ): "sent" | "failed" | undefined => {
    if (isSubmitting) {
      sending ??= { values, isChanged: false };
      sending.isChanged ||= !isSame(values, sending.values);
      return undefined;
    }
    const last = sending;
    sending = undefined;
    const isSent = count > 0 && count !== sentCount && last !== undefined;
    if (count !== sentCount) {
      sentCount = count;
      // With a change on the way, nobody can tell which text arrived. So it stays.
      sent = isSent && !last.isChanged ? last.values : undefined;
    }
    if (isSent && !last.isChanged && isLoading) isOver = true;
    return last && (isSent ? "sent" : "failed");
  };

  /** Whether the form shows another record now, or the same one with other defaults. */
  const followRecord = (next: FormSnapshot<TValues>): boolean => {
    if (isSame(next.defaults, record)) return false;
    record = copy(next.defaults);
    return true;
  };

  /** Returns whether there is something to save or to forget. */
  const follow = (next: FormSnapshot<TValues>): boolean => {
    const values = pick(next.values);
    const isSending = next.isSubmitting || sending !== undefined;
    const isSameText = isSame(next.values, shown);
    const before = pick(shown);
    shown = copy(next.values);
    const end = followSending(next, values);

    const isOther = followRecord(next);
    if (isOther && !isSending && !isSameText && isWorthSaving(draft)) {
      // The draft stays as it was, until somebody writes again.
      elsewhere = values;
    }
    if (elsewhere && isSame(values, elsewhere)) return false;
    elsewhere = undefined;

    const written = fields.filter(
      (field) => !isSame(values[field], before[field]),
    );
    if (isOther) {
      base = basesOf(next);
      changed.clear();
    } else if (isLoading) {
      for (const field of written) changed.add(field);
    }

    if (late) {
      for (const field of written) late[field] = values[field];
      if (end === undefined || end === "failed") {
        draft = late;
        if (end === "failed") bringBack();
        return true;
      }
      late = undefined;
    }
    draft = values;
    return true;
  };

  /** Not in the middle of what the form is telling. */
  const bringBack = (): void => {
    queueMicrotask(() => {
      const values = late;
      late = undefined;
      if (values && !isDetached && !isEnding && !elsewhere) {
        form.write(values as Partial<TValues>);
      }
    });
  };

  const api = persistSource<Draft>(
    {
      getState: () => draft,
      setState: (updater) => {
        const next = updater(draft);
        if (sending) late = { ...next };
        if (sending || elsewhere || isDetached) draft = next;
        else if (!isSame(next, draft)) form.write(next as Partial<TValues>);
      },
      subscribe: (listener) => ({
        unsubscribe: form.subscribe((next) => {
          if (isDetached) return;
          if (follow(next)) listener();
          if (isEnding && !sending) finish();
        }),
      }),
    },
    {
      ...options,
      // JSON has no `undefined`, and a cleared field would come back with its default.
      partialize: (values) =>
        Object.fromEntries(
          fields.map((field) => [
            field,
            values[field] === undefined && base[field] !== undefined
              ? null
              : values[field],
          ]),
        ) as Draft,
      skipPersist: () => !isWorthSaving(draft),
      onRehydrateStorage: (values) => {
        if (!isLoading) {
          changed.clear();
          isOver = false;
        }
        isLoading = true;
        const done = options.onRehydrateStorage?.(values);
        return (...result) => {
          isLoading = false;
          done?.(...result);
        };
      },
      merge: (saved, values) => {
        const merged = { ...values };
        if (isOver) return merged;
        for (const field of fields) {
          const value = (saved as Partial<Draft> | null)?.[field];
          if (
            value !== undefined &&
            !changed.has(field) &&
            isUntouched(values, field)
          ) {
            merged[field] = value;
          }
        }
        return merged;
      },
    },
  );

  const finish = (): void => {
    isDetached = true;
    // Written or sent before the storage answered: it has to wait for the rest of the
    // draft, or it would replace that.
    if (isLoading && (changed.size > 0 || isOver)) {
      void api.flush().then(api.destroy);
    } else {
      api.destroy();
    }
  };

  return {
    ...api,
    destroy: () => {
      if (isDetached || isEnding) return;
      // Whoever leaves for the next page while sending doesn't want the text back.
      if (sending) isEnding = true;
      else finish();
    },
  };
}
