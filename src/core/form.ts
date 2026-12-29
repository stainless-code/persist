import type {
  PersistApi,
  PersistOptions,
  PersistStorage,
} from "./persist-core";
import {
  createJSONStorage,
  destroyedError,
  persistSource,
} from "./persist-core";

/** What a form says about itself, whatever library made it. */
export interface FormSnapshot<TValues> {
  values: Partial<TValues>;
  /** Unknown as long as the form can't be reached. Nothing is saved until then. */
  defaults: Partial<TValues> | undefined;
  isSubmitting: boolean;
  /** Changes with each time it was sent well. 0 when the last time failed, or after a reset. */
  sent: number;
  /** Nobody has tried to send it since it was made or reset. */
  isNew: boolean;
}

export interface FormSource<TValues> {
  /** The form itself, as two drafts of it are two sources. */
  store: object;
  /** Whether it still tells how a send ended when the form was reset meanwhile. */
  tellsAfterReset: boolean;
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

/** To compare what a storage gives back, where a date may be text now. */
const asText = (value: unknown): string =>
  JSON.stringify(value, (_, part: unknown) =>
    part instanceof Set || part instanceof Map ? [...part] : part,
  );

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
  {
    fields,
    storage = createJSONStorage(() => localStorage),
    ...options
  }: PersistFormOptions<TValues, TField>,
): PersistApi<Pick<TValues, TField>> {
  type Draft = Pick<TValues, TField>;
  const pick = (values: Partial<TValues>): Draft =>
    copy(
      Object.fromEntries(fields.map((field) => [field, values[field]])),
    ) as Draft;

  /**
   * What a load needs to know of the one who writes. After `switchTo`, the load of the
   * last one can still be on its way, and ends with this.
   */
  interface Visit {
    /** The form where nobody has written. */
    base: Draft | undefined;
    sent: Draft | undefined;
    isLoading: boolean;
    /** Sent before the storage answered, so what it brings is over. */
    isOver: boolean;
    /** The fields that somebody changed while the storage was answering. */
    changed: Set<TField>;
    /** What is about to be saved. */
    draft?: Draft;
  }
  let visit: Visit;
  let draft: Draft;
  /** All of the form, since two records can be the same in what is saved. */
  let record: Partial<TValues> | undefined;
  let shown: Partial<TValues>;
  /** Whether the draft came to be here, and not in the form before it was handed over. */
  let isOwn: boolean;
  /** The next record that the form shows, while the draft of the last one is unsent. */
  let next: { base: Draft; values: Draft } | undefined;
  let sentCount: number;
  /** What is on its way, and what happened to the form since. */
  let sending:
    | { values: Draft; isChanged: boolean; wasReset: boolean }
    | undefined;
  /** A saved draft that came in while the form was on its way. */
  let late: Draft | undefined;
  /** A saved draft that came in before the form could be reached. */
  let waiting: unknown;
  let isDetached = false;
  /** From `switchTo` until the form is empty. What is in it now isn't for the old name. */
  let isLeaving = false;

  /** Takes the form as it is now, and knows nothing of what was before. */
  const begin = (): void => {
    const { defaults, sent: count, values } = form.read();
    draft = pick(values);
    visit = {
      base: defaults && pick(defaults),
      changed: new Set(),
      isLoading: false,
      isOver: false,
      sent: undefined,
    };
    record = copy(defaults);
    shown = copy(values);
    sentCount = count;
    next = sending = late = waiting = undefined;
    isOwn = isLeaving = false;
  };
  begin();

  const isUntouched = (
    values: Draft,
    field: TField,
    from = visit.base,
  ): boolean =>
    isSame(values[field], from?.[field]) ||
    (from?.[field] === undefined && isBlank(values[field]));
  const isPristine = (values: Draft, from = visit.base): boolean =>
    fields.every((field) => isUntouched(values, field, from));
  const isWorthSaving = (values: Draft, { base, sent } = visit): boolean =>
    !isPristine(values, base) && !isSame(values, sent);

  /** Takes from the saved draft what nobody has written over. */
  const mergeSaved = (
    saved: unknown,
    values: Draft,
    { base, changed, isOver } = visit,
  ): Draft => {
    const merged = { ...values };
    if (isOver) return merged;
    for (const field of fields) {
      const value = (saved as Partial<Draft> | null)?.[field];
      if (
        value !== undefined &&
        !changed.has(field) &&
        isUntouched(values, field, base)
      ) {
        merged[field] = value;
      }
    }
    return merged;
  };

  /** Not in the middle of what the form is telling. */
  const bringBack = (values: Draft): void => {
    isOwn = true;
    queueMicrotask(() => {
      if (!isDetached && !next) form.write(values as Partial<TValues>);
    });
  };

  /** Returns how a send ended, if one did. */
  const followSending = (
    { isNew, isSubmitting, sent: count }: FormSnapshot<TValues>,
    values: Draft,
  ): "sent" | "failed" | undefined => {
    if (isSubmitting) {
      if (!sending || sending.wasReset) {
        sending = { values, isChanged: false, wasReset: false };
      }
      sending.isChanged ||= !next && !isSame(values, sending.values);
      return undefined;
    }
    const last = sending;
    const isReset = last !== undefined && isNew && count === 0;
    if (isReset && form.tellsAfterReset) {
      last.wasReset = true;
      sentCount = 0;
      return undefined;
    }
    sending = undefined;
    // Without an answer to come, only the app can know. It empties the form when it has the
    // text. If the text is still there, it was a refetch.
    const isSent = isReset
      ? next !== undefined || isPristine(values)
      : count > 0 && count !== sentCount && last !== undefined;
    if (isReset || count !== sentCount) {
      sentCount = count;
      // With a change on the way, nobody can tell which text arrived. So it stays.
      visit.sent = last && isSent && !last.isChanged ? last.values : undefined;
    }
    if (last && isSent && !last.isChanged && visit.isLoading)
      visit.isOver = true;
    return last && (isSent ? "sent" : "failed");
  };

  /**
   * The form has other default values: those of the next record, or newer ones of this.
   * Returns whether it starts anew with them.
   */
  const followRecord = (
    defaults: Partial<TValues>,
    values: Draft,
    isSameText: boolean,
  ): boolean => {
    if (isSame(defaults, record)) return false;
    record = copy(defaults);
    const nextBase = pick(defaults);
    const isFresh = isPristine(values, nextBase);
    if (isFresh && !isSameText && isOwn && isWorthSaving(draft)) {
      next = { base: nextBase, values };
      return true;
    }
    visit.base = nextBase;
    next = undefined;
    if (isFresh) visit.changed.clear();
    return isFresh;
  };

  /** Returns whether there is something to save or to forget. */
  const follow = (snapshot: FormSnapshot<TValues>): boolean => {
    const values = pick(snapshot.values);
    if (!snapshot.defaults) return false;
    if (!visit.base) {
      visit.base = pick(snapshot.defaults);
      record = copy(snapshot.defaults);
      shown = copy(snapshot.values);
      draft = values;
      const merged = mergeSaved(waiting, values);
      if (!isSame(merged, values)) bringBack(merged);
      return false;
    }

    const last = { draft, isWorthSaving: isWorthSaving(draft) };
    const before = pick(shown);
    const written = fields.filter(
      (field) => !isSame(values[field], before[field]),
    );
    const isSameText = isSame(snapshot.values, shown);
    shown = copy(snapshot.values);
    const isAnew = followRecord(snapshot.defaults, values, isSameText);
    if (visit.isLoading && !isAnew)
      for (const field of written) visit.changed.add(field);
    const end = followSending(snapshot, values);

    if (next) {
      const isDone = visit.sent !== undefined && isSame(draft, visit.sent);
      if (!isDone && isSame(values, next.values)) return false;
      visit.base = next.base;
      next = undefined;
      late = undefined;
      isOwn = !isPristine(values);
      if (isDone) {
        draft = values;
        return true;
      }
    }
    if (late && end !== "sent") {
      for (const field of written) late[field] = values[field];
      draft = late;
      if (end === "failed") {
        bringBack(late);
        late = undefined;
      }
      return true;
    }
    late = undefined;
    // What was in the form before it was handed over isn't a draft yet.
    if (!isOwn && (isAnew || written.length === 0)) {
      draft = values;
      return false;
    }
    isOwn = true;
    draft = values;
    return (
      !isSame(draft, last.draft) || isWorthSaving(draft) !== last.isWorthSaving
    );
  };

  const optionsOf = (mine: Visit) => ({
    // JSON has no `undefined`, and a cleared field would come back with its default.
    partialize: (values: Draft) => {
      mine.draft = values;
      return Object.fromEntries(
        fields.map((field) => [
          field,
          values[field] === undefined && mine.base?.[field] !== undefined
            ? null
            : values[field],
        ]),
      ) as Draft;
    },
    skipPersist: () => !isWorthSaving(mine.draft ?? draft, mine),
    onRehydrateStorage: (values: Draft) => {
      if (!mine.isLoading) {
        mine.changed.clear();
        mine.isOver = false;
      }
      mine.isLoading = true;
      const done = options.onRehydrateStorage?.(values);
      return (state?: Draft, error?: unknown) => {
        mine.isLoading = false;
        done?.(state, error);
      };
    },
    merge: (saved: unknown, values: Draft) => {
      const isNow = mine === visit;
      if (!mine.base) {
        if (isNow) waiting = saved;
        return values;
      }
      // It started again on a form that already shows this draft.
      if (isNow) isOwn ||= asText(saved) === asText(values);
      return mergeSaved(saved, values, mine);
    },
  });

  const api = persistSource<Draft>(
    {
      store: form.store,
      getState: () => draft,
      setState: (updater) => {
        const loaded = updater(draft);
        if (isSame(loaded, draft)) return;
        isOwn = true;
        if (sending) late = { ...loaded };
        if (sending || next || isLeaving || isDetached) draft = loaded;
        else form.write(loaded as Partial<TValues>);
      },
      subscribe: (listener) => ({
        unsubscribe: form.subscribe((snapshot) => {
          if (!isDetached && !isLeaving && follow(snapshot)) listener();
        }),
      }),
    },
    {
      ...options,
      storage,
      crossTab: false,
      ...optionsOf(visit!),
    },
  );

  /**
   * The form was closed while it is sent. Once it arrived, its draft goes, but only that
   * one: by then somebody may have opened the form again and written something new.
   */
  const forgetWhenSent = async (isWritten: Promise<unknown>): Promise<void> => {
    let wasReset = sending?.wasReset ?? false;
    const hasArrived = new Promise<boolean>((resolve) => {
      const stop = form.subscribe(({ isNew, isSubmitting, sent: count }) => {
        const isSent = count > 0 && (wasReset || count !== sentCount);
        // Submitting again after a reset is another text.
        if (isSubmitting ? !wasReset : isNew && !isSent) {
          wasReset ||= !isSubmitting;
          return;
        }
        stop();
        resolve(!isSubmitting && isSent);
      });
    });
    if (!(await hasArrived)) return;
    // Only then the draft is complete, if the storage was still answering.
    await isWritten;
    const { name, partialize, storage: disk } = api.getOptions();
    const saved = await disk?.getItem(name);
    if (saved && asText(saved.state) === asText(partialize?.(draft))) {
      await disk?.removeItem(name);
    }
  };

  return {
    ...api,
    switchTo: async (name, reset) => {
      if (isDetached) throw destroyedError();
      // What is saved for the last one is what was there at this moment.
      const switching = api.switchTo(name, () => {
        try {
          return reset();
        } finally {
          begin();
          api.setOptions(optionsOf(visit));
        }
      });
      isLeaving = true;
      await switching;
    },
    destroy: () => {
      if (isDetached) return;
      isDetached = true;
      const isOnItsWay = sending !== undefined && !sending.isChanged;
      // Written before the storage answered: it has to wait for the rest of the draft, or
      // it would replace that. In the middle of a switch, that is under way already.
      const { changed, isLoading, isOver } = visit;
      const hasMore = !isLeaving && isLoading && (changed.size > 0 || isOver);
      if (!isOnItsWay && !hasMore) {
        api.destroy();
        return;
      }
      const isWritten = isLeaving
        ? Promise.resolve(api.destroy())
        : api.flush().then(api.destroy);
      if (!isOnItsWay) return;
      forgetWhenSent(isWritten).catch((error: unknown) => {
        const { name, onError } = api.getOptions();
        onError?.(error, { name, phase: "write" });
      });
    },
  };
}
