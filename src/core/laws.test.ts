import { describe, expect, it } from "bun:test";
import { readFileSync } from "node:fs";
import { isDeepStrictEqual as isSame } from "node:util";

import fc from "fast-check";

import { isDefault, play } from "../testing/device";
import type { Action, Entry, Fact, Setup, Slice } from "../testing/device";

// What Persist promises, checked with thousands of histories that nobody wrote down.
// docs/architecture.md § The laws says what this is for, and what to do when it fails.

const LOAD_AND_SAVE = "apps/docs/content/concepts/load-and-save.mdx";
const OPTIONS = "apps/docs/content/reference/options.mdx";
const guide = (name: string) => `apps/docs/content/guides/${name}.mdx`;

/** Each law, with the words that promise it, and where they are. */
const LAWS = {
  saved: [
    "`true` when the storage has the latest change",
    guide("save-less-often"),
  ],
  kept: ["Every change of the store is saved", LOAD_AND_SAVE],
  agree: ["`merge` puts it over the current state", LOAD_AND_SAVE],
  cleared: ["the next change would save it again", guide("several-users")],
  early: ["Nothing is written before loading has finished", LOAD_AND_SAVE],
  idle: [
    "If a change leaves what you save as it was, nothing is written",
    LOAD_AND_SAVE,
  ],
  ready: ["Says whether the saved state is in", OPTIONS],
  again: ["reads it again before it saves for the first time", LOAD_AND_SAVE],
  quiet: [
    "your page stays as it is: `hasHydrated()` stays `true`",
    LOAD_AND_SAVE,
  ],
  rests: ["so your UI never waits forever", LOAD_AND_SAVE],
  told: ["The error goes to `onError`", LOAD_AND_SAVE],
  ends: ["Whatever it throws, the load, the clear", "src/core/persist-core.ts"],
  throws: ["never breaks the code that changes your store", LOAD_AND_SAVE],
  outdated: [
    "a tab that meets data from a newer version stops saving",
    guide("change-the-shape"),
  ],
  over: [
    "What the store becomes after `destroy()` is never saved",
    "docs/architecture.md",
  ],
  silent: ["No echo loops", "src/core/persist-core.ts"],
  reads: [
    "would run again with each change of what is read in it",
    "src/core/persist-core.ts",
  ],
} as const;

type Law = keyof typeof LAWS;
type Seen = Extract<Fact, { is: "seen" }>;
interface Broken {
  law: Law;
  why: string;
  /** See `Name`. */
  hasMetStart?: boolean;
}

/** What is so for one name in the storage since everything was at rest the last time. */
interface Name {
  /** The entry of that time. `null` after a clear. */
  before: Entry;
  /** What the last change has made of the slice, if nothing else may win against it. */
  wish?: Slice;
  /** So it isn't what was there before. */
  isWishNews: boolean;
  changedBy: Set<number>;
  /** By another tab, through `onCrossTabRemove`. */
  wasReset: boolean;
  /** What is saved has changed, and not only something else. */
  isNews: boolean;
  isWritten: boolean;
  /** A tab has brought it along from another version. */
  isMigrated: boolean;
  /** Cleared, and nothing has changed since. This one lasts. */
  isCleared: boolean;
  /** A write has failed, or came after its time, and nothing has made up for it. */
  isOff: boolean;
  /** The entry is from an instance that was let go, and has an older time than expected. */
  isLate: boolean;
  /** Which instance of the newer version has written, while the old one was listening. */
  newer: number;
  /** The entry is what a tab has started with, and nobody has changed it. */
  isStart: boolean;
  /** A tab has heard of such an entry while a change waited there. */
  hasMetStart: boolean;
}
interface Instance {
  tab: number;
  name: Name;
  keys: Extract<Fact, { is: "attached" }>["keys"];
  isLoading: boolean;
  /** A load has ended. From then on, it says that it is ready. */
  hasLoaded: boolean;
  /** How many loads the start, the app and other tabs have asked for, and are to come. */
  asked: number;
  /** No microtask has passed since it was attached. A change now may be one of anything. */
  isNew: boolean;
  /** Nothing has begun to load since a clear. */
  isStale: boolean;
  /** What it has changed while it loads. It counts if the load finds nothing. */
  meanwhile?: Slice;
  /** Its latest change, while that waits for `throttleMs`. */
  waiting?: Slice;
  isOver: boolean;
  isOutdated: boolean;
  /** What is saved isn't what it was before the first change since a rest, a load or a clear. */
  hasNews: boolean;
  base?: Slice;
  /** What it has saved last, unless that write has failed. */
  own?: Slice;
  /** Its app has changed something that is saved here, or has cleared it, ever. */
  hasChanged: boolean;
  /** It told something in its first moment, so nobody knows what it has started with. */
  isStartUnknown: boolean;
  /** As long as the status says so. */
  hasFailed: boolean;
  isUntold: boolean;
  /** A read has failed, so it may not know what was there at its start. */
  isBlind: boolean;
  /** This load couldn't read the entry. */
  isUnread: boolean;
  /** How many loads couldn't, one after the other, since the last save or clear. */
  misses: number;
  /** A read has worked since then. */
  hasRead: boolean;
  /** A load that was asked for has found one. An app may start with that, and go on saving. */
  hasAccepted: boolean;
  /** The second read has found an entry of a newer version. */
  hasMet: boolean;
}

const READY = "it doesn't say whether the first load has ended";
const NO_NEWS = { hasNews: false, base: undefined, own: undefined };
const QUIET = {
  hasMetStart: false,
  wish: undefined,
  isNews: false,
  isWritten: false,
  isMigrated: false,
};

/** The first law that a history breaks. It knows the facts, and nothing of Persist. */
function judge(setup: Setup, facts: readonly Fact[]): Broken | undefined {
  const names = new Map<string, Name>();
  const instances = new Map<number, Instance>();
  let broken: Broken | undefined;
  const must = (law: Law, isKept: boolean, why: string, name?: Name) => {
    if (!isKept) broken ??= { law, why, hasMetStart: name?.hasMetStart };
  };

  const isMixed = setup.tabs === "old and new";
  /** What one tab saves is there before another one does anything. */
  const isInstant = setup.storage === "text" && setup.store !== "Valtio";
  /** Then a start value that nobody has changed is no news for a change that waits. */
  const isJudgingStart =
    isInstant && setup.throttleMs !== undefined && !setup.skipsDefaults;
  const mayMigrate = setup.entry === "other version" && setup.migrate !== "no";
  const text = (value: unknown) => JSON.stringify(value) ?? "nothing";
  const isOther = (entry: Entry) => entry !== null && "other" in entry;
  const owed = (slice: Slice) =>
    setup.skipsDefaults && isDefault(slice) ? null : slice;
  /** Nobody misses defaults that aren't saved. */
  const has = (entry: Entry, slice: Slice) =>
    isSame(entry, owed(slice)) ||
    (isDefault(slice) && (entry === null || isOther(entry)));
  const othersMigrate = (me: Instance) =>
    mayMigrate && othersOf(me).some(({ isLoading }) => isLoading);
  const othersOf = (me: Instance) =>
    [...instances.values()].filter(
      (it) => it !== me && it.name === me.name && !it.isOver,
    );

  let seen: Seen[] = [];
  for (const fact of facts) {
    if (broken) return broken;
    if (fact.is === "seen") seen.push(fact);
    else if (fact.is === "rest") {
      judgeRest(seen, fact.entries);
      for (const it of instances.values()) it.asked = 0;
    } else seen = [];

    if (fact.is === "broken") must(fact.law, false, fact.why);
    if (fact.is === "changed") change(fact);
    if (fact.is === "heard")
      for (const it of instances.values())
        if (it.tab === fact.tab && it.name === names.get(fact.name)) it.asked++;
    // The guide "Several tabs" says that a change which waits may lose against a load.
    if (fact.is === "heard")
      for (const it of instances.values()) {
        const { tab, name, waiting } = it;
        if (!waiting || tab !== fact.tab || name !== names.get(fact.name))
          continue;
        // But a start value that nobody has changed is no news for it.
        const isStart =
          isJudgingStart &&
          !it.isStartUnknown &&
          !!fact.entry &&
          isDefault(fact.entry as Slice) &&
          name.isStart;
        if (isStart) name.hasMetStart = true;
        else name.wish = undefined;
      }
    if (fact.is === "attached") {
      const { at, tab, keys, entry } = fact;
      const name = names.get(fact.name) ?? {
        ...QUIET,
        before: entry,
        changedBy: new Set(),
        wasReset: false,
        isWishNews: false,
        isCleared: false,
        isOff: false,
        isLate: false,
        newer: -1,
        isStart: false,
      };
      names.set(fact.name, name);
      const hasNone = setup.storage === "none";
      name.isOff ||= hasNone;
      instances.set(at, {
        ...NO_NEWS,
        tab,
        name,
        keys,
        isLoading: true,
        hasLoaded: false,
        asked: 1,
        isStale: false,
        isNew: true,
        isOver: false,
        isOutdated: false,
        hasChanged: false,
        isStartUnknown: false,
        hasFailed: hasNone,
        isUntold: false,
        isBlind: false,
        isUnread: false,
        misses: 0,
        hasRead: false,
        hasAccepted: false,
        hasMet: false,
      });
    }
    if (!("at" in fact)) continue;

    const me = instances.get(fact.at)!;
    const { name } = me;
    const others = othersOf(me);
    const hasChangedIt = name.changedBy.has(me.tab);
    switch (fact.is) {
      case "loading": {
        must("ready", fact.isReady === me.hasLoaded, READY);
        must("quiet", me.asked > 0, "it begins to load, and nobody has asked");
        me.asked--;
        me.hasMet = false;
        me.isLoading = true;
        me.isStale = false;
        break;
      }
      case "loaded": {
        must("ready", fact.isReady, "it tells that it has loaded, and says no");
        must("ready", me.isLoading, "it tells of one load twice");
        me.isLoading = false;
        me.hasLoaded = true;
        // However often the app loads, the save still reads once more.
        me.misses = me.isUnread ? 1 : 0;
        if (me.isUnread) me.hasRead = me.isUnread = false;
        if (me.meanwhile && name.changedBy.size === 1 && !othersMigrate(me)) {
          name.wish = me.meanwhile;
          name.isWishNews = me.hasNews;
        }
        me.meanwhile = undefined;
        break;
      }
      case "merged": {
        must(
          "cleared",
          !me.isStale,
          "a load has brought back what was cleared",
        );
        must(
          "over",
          !me.isOver,
          "a load has changed the store after destroy()",
        );
        Object.assign(me, NO_NEWS, { meanwhile: undefined });
        // The second read tells nobody that it is over.
        if (!me.isLoading) me.misses = 0;
        break;
      }
      case "write": {
        const { slice, isMigration } = fact;
        must(
          "outdated",
          !me.isOutdated,
          "a tab that knows it is old has written",
        );
        must(
          "early",
          !me.isLoading || isMigration || me.isOver,
          `${text(slice)} was written while it loaded`,
        );
        must(
          "outdated",
          !me.hasMet || me.isOver,
          "a tab has found a newer version, and has written over it",
        );
        name.isWritten ||= slice !== null;
        must(
          "again",
          me.misses !== 1 || me.hasRead || me.isOver,
          `${text(slice)} was written over an entry that couldn't be read`,
        );
        me.misses = 0;
        // Whoever goes back to it has no news, and the change of another tab stays.
        if (slice && !isMigration) me.own = slice as Slice;
        name.isStart = !me.hasChanged && !me.isStartUnknown;
        name.isMigrated ||= isMigration;
        if (me.waiting && has(slice, me.waiting)) me.waiting = undefined;
        const { before } = name;
        // `migrate` changes nothing here, so what it brings is what was there.
        if (isMigration && !isMixed && before && "other" in before)
          must(
            "agree",
            before.other === "broken" || isSame(slice, before.other),
            `a migration has made ${text(slice)} of ${text(before.other)}`,
          );
        const isHeard = others.every((it) => !it.isLoading && !it.isBlind);
        if (me.tab === 1 && slice && isHeard) name.newer = fact.at;
        // What a store still had on its way comes after the next one has begun.
        const isLate =
          me.isOver &&
          [...instances].some(
            ([at, it]) => it.name === name && it.tab === me.tab && at > fact.at,
          );
        name.isLate = isLate;
        if (isLate) Object.assign(name, { isOff: true, isCleared: false });
        // Another version brings the entry along, and a save that has failed is made up for,
        // also over a change of the other tab.
        const isOwn = isMixed || isMigration || me.hasFailed;
        if (isLate || (isOwn && !hasChangedIt)) {
          Object.assign(name, { wish: undefined, before: slice });
          for (const it of others) Object.assign(it, NO_NEWS);
          name.changedBy.add(me.tab);
        }
        break;
      }
      case "failed": {
        me.own = undefined;
        Object.assign(name, { wish: undefined, isOff: true, newer: -1 });
        me.hasFailed = me.isUntold = true;
        break;
      }
      // The app's own code throws while the state is so. Nothing can be saved then.
      case "faulty": {
        Object.assign(name, { wish: undefined, isOff: true, newer: -1 });
        me.hasFailed = true;
        break;
      }
      case "read": {
        me.hasRead = true;
        me.hasAccepted ||= fact.isNewer && me.isLoading;
        me.hasMet ||=
          fact.isNewer && !me.isLoading && me.misses === 1 && !me.hasAccepted;
        // A new load may have overtaken the one that couldn't.
        if (me.isLoading) me.isUnread = false;
        break;
      }
      case "missed": {
        if (me.isLoading) me.isUnread = true;
        else me.misses++;
        break;
      }
      case "unread": {
        // The first change after it may lose, and a second read may fail as well.
        Object.assign(name, { wish: undefined, isOff: true, newer: -1 });
        me.isBlind = true;
        break;
      }
      case "told": {
        me.isUntold = false;
        break;
      }
      case "cleared": {
        Object.assign(name, QUIET, { before: null });
        // A change that still waits in another tab may be taken back there: no news then.
        for (const it of [me, ...others])
          if (it === me || !it.waiting) Object.assign(it, NO_NEWS);
        me.isStale = true;
        me.hasChanged = true;
        Object.assign(me, { meanwhile: undefined, waiting: undefined });
        Object.assign(me, { misses: 0, isUnread: false, hasMet: false });
        // Open: what another tab has on its way may come after it.
        name.isCleared =
          others.every((it) => !it.isLoading && !it.hasFailed) &&
          [...name.changedBy].every((tab) => tab === me.tab);
        break;
      }
      case "outdated": {
        must("outdated", !me.isOutdated, "onOutdated was called twice");
        me.isOutdated = true;
        name.wish = undefined;
        break;
      }
      case "destroyed": {
        me.isOver = true;
        break;
      }
      case "flushed": {
        const isExcused = me.isOver || me.hasFailed || me.isOutdated;
        must(
          "saved",
          fact.isSaved || isExcused,
          "flush() says false, and nothing has failed",
        );
        if (fact.isSaved) judgeSaved(fact);
        break;
      }
      case "seen": {
        me.isNew = false;
        must("ready", fact.isReady === me.hasLoaded, READY);
        must(
          "outdated",
          !me.isOutdated || fact.status !== "saved",
          "a tab that knows it is old says that it has saved",
        );
        if (fact.status === "saved" && fact.isReady) judgeSaved(fact);
        // Such as a change of something that isn't saved. No write follows, and nothing waits.
        if (fact.status === "saved") me.waiting = undefined;
        break;
      }
      default:
    }
  }
  return broken;

  function change({
    tab,
    before,
    state,
    isReset,
  }: Extract<Fact, { is: "changed" }>) {
    for (const it of instances.values()) {
      if (tab === it.tab && isReset) it.asked++;
      if (tab !== it.tab || it.isOver || it.isOutdated) continue;
      const { name, keys } = it;
      if (isReset) {
        // No change of the app. One that waits for `throttleMs` may lose, as against a load.
        if (setup.throttleMs !== undefined && name.changedBy.has(tab))
          name.wish = undefined;
        Object.assign(it, NO_NEWS, { meanwhile: undefined, hasRead: true });
        name.wasReset = true;
        continue;
      }
      const [was, slice] = [before, state].map((all) =>
        Object.fromEntries(keys.map((key) => [key, all[key]])),
      );
      it.base ??= was;
      it.hasNews = !isSame(it.base, slice);
      name.isNews ||= it.isNew || !isSame(was, slice);
      it.hasChanged ||= it.isNew || !isSame(was, slice);
      it.isStartUnknown ||= it.isNew;
      name.isCleared = false;
      name.changedBy.add(tab);
      if (setup.throttleMs !== undefined) it.waiting = slice;
      if (it.isLoading) it.meanwhile = slice;
      // It saves its own state if it finds nothing, and else the change of the other tab stays.
      const isNoNews =
        isSame(was, slice) ||
        !it.hasNews ||
        (!!it.own && isSame(it.own, slice));
      if (name.changedBy.size > 1 && isNoNews) {
        if (it.hasChanged || !isJudgingStart || !isDefault(slice))
          name.wish = undefined;
        continue;
      }
      // Two tabs at once: a storage that answers at once has them in order, unless one waits.
      const isInOrder =
        isInstant &&
        othersOf(it).every(
          (other) =>
            (!other.waiting ||
              (isJudgingStart &&
                !other.hasChanged &&
                isDefault(other.waiting))) &&
            !other.meanwhile &&
            !other.hasFailed &&
            // It may have read already, and save in a moment.
            other.misses === 0,
        );
      const mayLose =
        it.isLoading ||
        it.misses > 0 ||
        (name.changedBy.size > 1 && !isInOrder) ||
        othersMigrate(it) ||
        // What was on its way before the reset is loaded again.
        (name.wasReset && !it.hasNews);
      name.isWishNews = it.hasNews;
      name.wish = mayLose ? undefined : slice;
    }
  }

  function judgeSaved({
    at,
    slice,
    entry,
  }: {
    at: number;
    slice: Slice;
    entry: Entry;
  }) {
    const me = instances.get(at)!;
    const { name, hasNews, tab } = me;
    // The guide allows that an old version wins in the very moment of a change. And what
    // another tab has waiting is written over this one.
    const isSure =
      hasNews &&
      !name.isLate &&
      isSame(name.wish, slice) &&
      name.changedBy.has(tab) &&
      othersOf(me).every(({ waiting }) => !waiting) &&
      !(isMixed && isOther(entry));
    must(
      "saved",
      !isSure || has(entry, slice),
      `${text(slice)} is called saved, and the entry is ${text(entry)}`,
      name,
    );
  }

  /** Everything has arrived, so the storage and the tabs must agree. */
  function judgeRest(all: Seen[], entries: Record<string, Entry>) {
    for (const { at, isReady, status, entry } of all) {
      const me = instances.get(at)!;
      const { tab, name, isOutdated } = me;
      const mayFail = me.hasFailed || isOutdated;
      must("rests", isReady, "nothing is on its way, and it still loads");
      must("rests", !me.isLoading, "it has loaded, and nobody was told");
      must(
        "rests",
        status === "saved" || (status === "failed" && mayFail),
        `nothing is on its way or has failed, and the status is ${status}`,
      );
      must("told", !me.isUntold, "a write has failed, and onError wasn't told");
      const isOld = isMixed && tab === 0 && name.newer > at && isOther(entry);
      must(
        "outdated",
        !isOld || isOutdated,
        "a newer version has saved, and the old tab hasn't noticed",
      );
      Object.assign(me, NO_NEWS, { hasFailed: status === "failed" });
    }
    for (const [title, name] of names) {
      const { before, wish, isNews, changedBy } = name;
      const entry = entries[title] ?? null;
      const mine = all.filter(({ at }) => instances.get(at)!.name === name);
      must(
        "cleared",
        !name.isCleared || entry === null,
        `nothing has changed since the clear, and ${text(entry)} is there`,
      );
      if (!isMixed && !name.isOff) {
        // With no entry, or a broken one, a change of anything saves the defaults once.
        const isFree =
          changedBy.size > 0 &&
          (before === null || isSame(before, { other: "broken" }));
        const isMigrated =
          name.isMigrated || (isOther(before) && setup.migrate !== "no");
        must(
          "idle",
          !name.isWritten || isNews || isFree || isMigrated,
          `nothing that is saved has changed, and ${text(entry)} was written over ${text(before)}`,
        );
        const isLeft =
          !name.isWishNews && (entry === null || isSame(entry, before));
        must(
          "kept",
          !wish || isLeft || has(entry, wish),
          `the last change made it ${text(wish)}, and the entry is ${text(entry)}`,
          name,
        );
        if (entry && !isOther(entry))
          for (const { slice } of mine)
            must(
              "agree",
              isSame(slice, entry),
              `a tab has ${text(slice)}, and the entry is ${text(entry)}`,
            );
      }
      Object.assign(name, QUIET, { before: entry, wasReset: false });
      changedBy.clear();
      if (
        mine.every(
          ({ slice, status }) =>
            status === "saved" && isSame(entry, owed(slice)),
        )
      )
        name.isOff = name.isLate;
    }
  }
}

interface History {
  setup: Setup;
  actions: Action[];
}
interface Known {
  /** The laws that it breaks. The first one is broken by the history below. */
  laws: Law[];
  /** The shortest history that shows it. */
  setup: Partial<Setup>;
  actions: object[];
  /** Whether it can be the reason in another history, too. */
  mayBe: (broken: Broken) => boolean;
}

/** What is broken today, by its issue. A line goes with the fix, and a test insists on it. */
const KNOWN: Record<string, Known> = {
  // A tab saves its start value, and a change that waits in another one is replaced by it.
  // The 5000 don't find it. So with the fix, this history moves to `FOUND`.
  "#116": {
    laws: ["kept", "saved"],
    setup: { tabs: "two", throttleMs: 50 },
    actions: [
      { do: "flush" },
      { do: "set", field: "menu", to: 1 },
      { do: "wait", ms: 50 },
      { do: "set", tab: 1, field: "a", to: 2 },
    ],
    mayBe: ({ hasMetStart }) => !!hasMetStart,
  },
};

/** Once broken, and too rare to come up in the 5000. */
const FOUND: Record<string, Pick<Known, "setup" | "actions">> = {
  "a change back to its own last save, over a newer one of another tab": {
    setup: { tabs: "two", throttleMs: 50 },
    actions: [
      { do: "set", tab: 1, field: "a", to: 1 },
      { do: "wait", ms: 50 },
      { do: "set", tab: 1, field: "a", to: 3 },
      { do: "set", field: "a", to: 3 },
      { do: "destroy" },
      { do: "set", tab: 1, field: "a", to: 1 },
      { do: "destroy", tab: 1 },
    ],
  },
  "a change that waits, when defaults come from a tab that went back to them": {
    setup: { tabs: "two", throttleMs: 50 },
    actions: [
      { do: "rest" },
      { do: "set", field: "a", to: 1 },
      { do: "set", field: "a", to: 0 },
      { do: "wait", ms: 50 },
      { do: "destroy" },
      { do: "set", tab: 1, field: "a", to: 2 },
      { do: "arrive", which: 0 },
    ],
  },
  "a change while the start is being saved after a failed read": {
    setup: { storage: "coded", reactsTo: "error" },
    actions: [
      { do: "set", field: "a", to: 1 },
      { do: "rest" },
      { do: "fail a read" },
      { do: "attach", user: 1, empty: false },
      { do: "set", field: "a", to: 0 },
      { do: "arrive", which: 0 },
    ],
  },
  "a change that Valtio tells after the status of another one": {
    setup: { store: "Valtio", throttleMs: 50, reactsTo: "status" },
    actions: [
      { do: "rest" },
      { do: "fail a read" },
      { do: "attach", user: 0, empty: true },
      { do: "set", field: "menu", to: 1, passes: "nothing" },
      { do: "flush" },
    ],
  },
  "a menu that closes before another tab clears": {
    setup: { store: "Valtio", tabs: "old and new", throttleMs: 50 },
    actions: [
      { do: "set", tab: 1, field: "a", to: 3 },
      { do: "set", tab: 1, field: "menu", to: 1 },
      { do: "flush", tab: 1 },
      { do: "set", tab: 1, field: "menu", to: 1 },
      { do: "clear" },
      { do: "set", tab: 1, field: "a", to: 3 },
    ],
  },
  "a newer version that the second read finds": {
    setup: { tabs: "old and new", storage: "slow" },
    actions: [
      { do: "fail a read" },
      { do: "rest" },
      { do: "set", tab: 1, field: "a", to: 1 },
      { do: "set", field: "a", to: 1 },
    ],
  },
  "a change right after a reset, over an entry of its own": {
    setup: {
      tabs: "two",
      entry: "saved",
      throttleMs: 50,
      skipsDefaults: true,
    },
    actions: [
      { do: "rest" },
      { do: "clear", tab: 1, passes: "nothing" },
      { do: "set", field: "a", to: 3, passes: "nothing" },
      { do: "wait", ms: 50 },
      { do: "arrive", which: 0, passes: "nothing" },
      { do: "set", field: "b", to: 1 },
    ],
  },
  "a change right after a reset that is taken back": {
    setup: {
      tabs: "two",
      entry: "saved",
      throttleMs: 50,
      skipsDefaults: true,
    },
    actions: [
      { do: "rest" },
      { do: "clear", tab: 1, passes: "nothing" },
      { do: "set", field: "a", to: 3, passes: "nothing" },
      { do: "flush" },
      { do: "arrive", which: 0, passes: "nothing" },
      { do: "set", field: "a", to: 3 },
      { do: "set", field: "a", to: 0 },
    ],
  },
};

const complete = ({
  setup,
  actions,
}: Pick<Known, "setup" | "actions">): History => ({
  setup: {
    store: "at once",
    storage: "text",
    tabs: "one",
    parts: 1,
    entry: "none",
    migrate: "no",
    skipsDefaults: false,
    ...setup,
  },
  actions: actions.map((action) => ({
    tab: 0,
    passes: "all",
    ...action,
  })) as Action[],
});

const one = fc.constantFrom;
const act = (weight: number, shape: object) => ({
  weight,
  arbitrary: fc.record({
    tab: one(0, 1),
    passes: one("all", "a tick", "nothing"),
    ...shape,
  }) as unknown as fc.Arbitrary<Action>,
});
const HISTORIES = fc.record({
  setup: fc.record({
    store: one("at once", "in place", "Valtio"),
    storage: one("text", "slow", "objects", "coded", "coded twice", "none"),
    tabs: one("one", "one", "two", "old and new"),
    parts: one(1, 2),
    entry: one("none", "saved", "other version", "broken"),
    migrate: one("no", "at once", "slow"),
    throttleMs: one(undefined, 50),
    skipsDefaults: fc.boolean(),
    isFragile: one(false, false, true),
    reactsTo: one(undefined, undefined, "loading", "loaded", "status", "error"),
  }),
  actions: fc.array(
    fc.oneof(
      act(8, {
        do: one("set"),
        field: one("a", "a", "b", "menu", "menu"),
        to: one(0, 1, 2, 3),
      }),
      act(6, { do: one("arrive"), which: fc.nat(3) }),
      act(5, {
        do: one(
          "flush",
          "clear",
          "rehydrate",
          "destroy",
          "fail a write",
          "fail a read",
        ),
      }),
      act(4, { do: one("rest") }),
      act(3, {
        do: one("attach"),
        user: one(0, 1),
        empty: one(true, true, false),
      }),
      act(1, { do: one("wait"), ms: one(50) }),
    ),
    { maxLength: 16, size: "max" },
  ),
}) as fc.Arbitrary<History>;

const { LAWS_RUNS, LAWS_HISTORY } = process.env;

async function check({ setup, actions }: History) {
  const facts = await play(setup, actions);
  const broken = judge(setup, facts);
  if (!broken) return;
  const { law, why } = broken;
  const isKnown = Object.values(KNOWN).some(
    ({ laws, mayBe }) => laws.includes(law) && mayBe(broken),
  );
  if (isKnown && !LAWS_HISTORY) return;
  const [words, place] = LAWS[law];
  const lines = [
    `The law "${law}" is broken: ${why}.`,
    `${place} promises: ${words}`,
    `Setup    ${JSON.stringify(setup)}`,
    ...actions.map((action, i) => `Action ${i + 1} ${JSON.stringify(action)}`),
    `Run it again, with all that happens: LAWS_HISTORY='${JSON.stringify({ setup, actions })}' bun test src/core/laws.test.ts`,
    ...(LAWS_HISTORY ? facts.map((fact) => JSON.stringify(fact)) : []),
  ];
  throw new Error(lines.join("\n"));
}

describe("the laws", () => {
  if (LAWS_HISTORY) {
    it("hold for LAWS_HISTORY", () =>
      check(JSON.parse(LAWS_HISTORY) as History));
    return;
  }

  it("hold for generated histories", async () => {
    // The same ones each time, so that no pull request fails by chance.
    const numRuns = Number(LAWS_RUNS ?? 5000);
    if (!(Number.isInteger(numRuns) && numRuns > 0))
      throw new Error(`LAWS_RUNS has to be a number above 0, not ${LAWS_RUNS}`);
    const options =
      LAWS_RUNS === undefined ? { numRuns, seed: 1 } : { numRuns };
    const { errorInstance } = await fc.check(
      fc.asyncProperty(HISTORIES, check),
      options,
    );
    if (errorInstance) throw errorInstance;
  }, 600_000);

  for (const [what, history] of Object.entries(FOUND))
    it(`hold for ${what}`, () => check(complete(history)));

  for (const [issue, known] of Object.entries(KNOWN))
    it(`${issue} still breaks "${known.laws[0]}". If not, take it out of KNOWN`, async () => {
      const { setup, actions } = complete(known);
      const broken = judge(setup, await play(setup, actions));
      expect(broken?.law).toBe(known.laws[0]);
    });

  it("are promised in the words that they quote", () => {
    for (const [words, place] of Object.values(LAWS)) {
      const text = readFileSync(
        new URL(`../../${place}`, import.meta.url),
        "utf8",
      );
      expect(text.replace(/\s+(\* )?/g, " ")).toContain(words);
    }
  });
});
