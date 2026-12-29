import { render } from "preact";
import type { ComponentChildren } from "preact";
import { useEffect, useLayoutEffect, useRef, useState } from "preact/hooks";

import { isSame, itemsOn, kindOf, put, show } from "./compare";
import type { Row } from "./compare";
import { createDesk, report, say, size } from "./desk";
import type { Desk, Look, Mode } from "./desk";
import type { PanelProps } from "./draw";
import { style } from "./style";

const HOLES = 32;
const ROWS_AT_ONCE = 200;
const MODES: [Mode, string][] = [
  ["works", "works"],
  ["full", "is full"],
  ["blocked", "is blocked"],
];

/** One hole for each bit of a fingerprint: other values, other holes. */
const holesOf = (print: string): boolean[] => {
  let hash = 2166136261;
  for (const letter of print) {
    hash = Math.imul(hash ^ letter.codePointAt(0)!, 16777619);
  }
  return Array.from(
    { length: HOLES },
    (_, bit) => print !== "" && ((hash >>> bit) & 1) === 1,
  );
};

const agoOf = (time: number): string => {
  const seconds = Math.max(0, Math.round((Date.now() - time) / 1000));
  if (seconds < 4) return "just now";
  if (seconds < 60) return `${seconds} seconds ago`;
  if (seconds < 3600) return `${Math.floor(seconds / 60)} min ago`;
  if (seconds < 86400) return `${Math.floor(seconds / 3600)} h ago`;
  return `on ${new Date(time).toLocaleDateString()}`;
};

const clock = (time: number): string => {
  const date = new Date(time);
  return [date.getHours(), date.getMinutes(), date.getSeconds()]
    .map((part) => String(part).padStart(2, "0"))
    .join(":");
};

/** `like this` as code. */
const Text = ({ children }: { children: string }) => (
  <>
    {children
      .split("`")
      .map((part, index) =>
        index % 2 === 1 ? <code class="mono">{part}</code> : part,
      )}
  </>
);

const answerOf = (
  looks: Look[],
): { answer: ComponentChildren; sub: string } => {
  const of = (state: Look["state"]) =>
    looks.filter((look) => look.state === state);
  const names = (some: Look[]) => some.map(({ name }) => name).join(", ");
  const [failed, waiting, partly, empty] = [
    of("failed"),
    of("waiting"),
    of("partly"),
    of("empty"),
  ];
  if (failed.length > 0) {
    return {
      answer: <b class="no">No.</b>,
      sub: `${names(failed)}: ${failed[0]!.short}. Your app goes on without it.`,
    };
  }
  if (waiting.length > 0) {
    return {
      answer: <b class="wait">In a moment.</b>,
      sub: `${names(waiting)}: ${waiting[0]!.short}.`,
    };
  }
  if (partly.length > 0) {
    return {
      answer: <b class="wait">Almost.</b>,
      sub: `${names(partly)}: ${partly[0]!.short}.`,
    };
  }
  if (empty.length === looks.length) {
    return {
      answer: <b>Nothing to lose yet.</b>,
      sub: "Change something in your app, and it is saved.",
    };
  }
  const bytes = looks.reduce((sum, look) => sum + (look.bytes ?? 0), 0);
  return {
    answer: <b>Yes.</b>,
    sub: `${looks.length - empty.length} of ${looks.length} stores saved${bytes > 0 ? `, ${size(bytes)}` : ""}.`,
  };
};

const Value = ({ look, row }: { look: Look; row: Row }) => {
  /** What the app had when the edit began: it goes on changing meanwhile. */
  const [start, setStart] = useState<{ value: unknown; items: unknown[] }>();
  const isEditing = start !== undefined;
  const box = useRef<HTMLInputElement>(null);
  // Before the next paint: a quick typist would lose the first letters.
  useLayoutEffect(() => {
    if (!isEditing) return;
    box.current?.focus();
    box.current?.select();
  }, [isEditing]);
  const { app, key, path } = row;
  const { source } = look.store;
  const set = (value: unknown) =>
    source.setState((state) => put(state, path, value));

  if (start) {
    let isOver = false;
    const end = (text?: string) => {
      // Taking the box away blurs it, and that would save what Escape has cancelled.
      if (isOver) return;
      isOver = true;
      setStart(undefined);
      if (text === undefined || text === String(start.value)) return;
      // A list may have moved meanwhile, and another item would be changed.
      if (!isSame(itemsOn(source.getState(), path), start.items)) return;
      if (typeof start.value === "string") set(text);
      else if (text.trim() !== "" && Number.isFinite(+text)) set(+text);
    };
    return (
      <input
        ref={box}
        aria-label={`New value of ${key}`}
        defaultValue={String(start.value)}
        onBlur={(event) => end(event.currentTarget.value)}
        onKeyDown={(event) => {
          // The app has shortcuts too.
          event.stopPropagation();
          if (event.key === "Enter") end(event.currentTarget.value);
          if (event.key === "Escape") end();
        }}
      />
    );
  }
  if (!["string", "number", "boolean"].includes(typeof app)) {
    return <span class="val">{show(app)}</span>;
  }
  return (
    <button
      type="button"
      class="val"
      title="Change it in your app"
      onClick={() =>
        typeof app === "boolean"
          ? set(!app)
          : setStart({ value: app, items: itemsOn(source.getState(), path) })
      }
    >
      {show(app)}
    </button>
  );
};

const Leaf = ({ look, row }: { look: Look; row: Row }) => {
  const why = () => {
    if (!row.isOff) return undefined;
    if (row.isOtherKind) return `comes back as ${kindOf(row.back)}`;
    if (look.state === "waiting") return "waits";
    if (row.app === undefined) return "comes back";
    return row.isWritten && look.saved ? "comes back different" : "not saved";
  };
  return (
    <div
      class={row.isOff ? "leaf off" : "leaf"}
      style={{ "--d": Math.max(0, row.path.length - 1) }}
    >
      <span>{row.key}</span>
      {row.isGroup ? (
        Array.isArray(row.app) && (
          <span class="quiet">{row.app.length} in a list</span>
        )
      ) : (
        <>
          {row.isOff && row.back !== undefined && !row.isOtherKind && (
            <span class="old">{show(row.back)}</span>
          )}
          {row.app !== undefined && <Value look={look} row={row} />}
        </>
      )}
      {row.isOff && <span class="why">{why()}</span>}
      {row.isLeftOut && row.path.length === 1 && (
        <span class="quiet">left out by partialize</span>
      )}
    </div>
  );
};

const Tree = ({ look }: { look: Look }) => {
  const [count, setCount] = useState(ROWS_AT_ONCE);
  const { rows } = look;
  // What doesn't come back must not hide below thousands of rows that do.
  const hidden = rows.slice(count).filter((row) => row.isOff);
  return (
    <div class="tree mono">
      {[...hidden.slice(0, ROWS_AT_ONCE), ...rows.slice(0, count)].map(
        (row) => (
          <Leaf key={JSON.stringify(row.path)} look={look} row={row} />
        ),
      )}
      {rows.length === 0 && <div class="leaf quiet">It has no values.</div>}
      {rows.length > count && (
        <button
          type="button"
          class="more"
          onClick={() => setCount(count + ROWS_AT_ONCE * 5)}
        >
          Show more, {rows.length - count} are left
        </button>
      )}
    </div>
  );
};

const Store = ({
  desk,
  look,
  onRemove,
}: {
  desk: Desk;
  look: Look;
  onRemove: () => void;
}) => {
  const [isCopied, setIsCopied] = useState(false);
  const [byHand, setByHand] = useState<string>();
  useEffect(() => {
    if (!isCopied) return;
    const timer = setTimeout(() => setIsCopied(false), 1500);
    return () => clearTimeout(timer);
  }, [isCopied]);
  const { bytes, copies, name, place, saved, state, store } = look;
  const { maxAge, version = 0 } = store.api.getOptions();
  const savedAt = state === "safe" && saved?.timestamp;

  return (
    <section class="one" aria-label={name}>
      <div class="top">
        <div>
          <strong class="name">{name}</strong>
          <p class={state === "failed" ? "bad" : ""}>
            {savedAt && `Saved ${agoOf(savedAt)}. `}
            <Text>{look.long}</Text>
          </p>
        </div>
        <button
          type="button"
          class="key"
          disabled={!saved || store.isOutdated()}
          title="Your app gets the saved values again"
          onClick={() => void store.api.rehydrate()}
        >
          Go back to saved
        </button>
        <button
          type="button"
          class="key"
          disabled={!saved || desk.mode() === "blocked"}
          onClick={onRemove}
        >
          Delete
        </button>
        <button
          type="button"
          class="key"
          onClick={async (event) => {
            const text = report(desk);
            const { defaultView } = event.currentTarget.ownerDocument;
            try {
              await defaultView!.navigator.clipboard.writeText(text);
              setIsCopied(true);
              setByHand(undefined);
            } catch {
              // Not on `https`, or not allowed.
              setByHand(text);
            }
          }}
        >
          {isCopied ? "Copied" : "Copy for your agent"}
        </button>
      </div>
      {byHand && (
        <textarea
          class="by-hand mono"
          readOnly
          aria-label="Copy this"
          value={byHand}
          onFocus={(event) => event.currentTarget.select()}
        />
      )}
      <Tree key={look.id} look={look} />
      <div class="facts">
        <span>
          {saved
            ? `${bytes === undefined ? "Saved" : size(bytes)} in ${place}`
            : `Nothing in ${place}`}
        </span>
        <span>Version {saved?.version ?? version}</span>
        {maxAge !== undefined && (
          <span>Forgotten after {Math.round(maxAge / 1000)} seconds</span>
        )}
        {place === "sessionStorage" && <span>Gone when the tab is closed</span>}
        {copies > 1 && (
          <span>{copies} stores have this name. This is the newest.</span>
        )}
      </div>
    </section>
  );
};

const Log = ({ desk }: { desk: Desk }) => {
  const events = desk.log().toReversed();
  const Line = ({ event }: { event: (typeof events)[number] }) => (
    <>
      <time class="mono">{clock(event.at)}</time> <b>{event.name}</b>{" "}
      {say(event)}
    </>
  );
  const isBad = (event: (typeof events)[number]) =>
    event.error !== undefined ? "bad" : "";
  return (
    <details>
      <summary>
        {events[0] ? (
          <span class={isBad(events[0])}>
            <Line event={events[0]} />
          </span>
        ) : (
          <span>Nothing happened yet</span>
        )}
      </summary>
      <ol>
        {events.slice(1).map((event, index) => (
          <li key={events.length - index} class={isBad(event)}>
            <Line event={event} />
          </li>
        ))}
      </ol>
    </details>
  );
};

/** Kept while the panel is closed, so that it opens where it was. */
let picked: string | undefined;
/** The same store under another name, once the app has changed the user. */
let pickedStore: WeakRef<Look["store"]> | undefined;

export const Panel = ({
  desk,
  devtoolsOpen,
  theme,
}: PanelProps & { desk: Desk }) => {
  const [, setTurn] = useState(0);
  const [removed, setRemoved] = useState<Look>();
  const list = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!devtoolsOpen) return;
    return desk.watch(() => setTurn((turn) => turn + 1));
  }, [desk, devtoolsOpen]);
  useEffect(() => {
    if (!removed) return;
    const timer = setTimeout(() => setRemoved(undefined), 7000);
    return () => clearTimeout(timer);
  }, [removed]);

  const looks = desk.looks();
  const one =
    looks.find(({ id }) => id === picked) ??
    looks.find(({ store }) => store === pickedStore?.deref()) ??
    looks[0];
  // Another store may get the old name later.
  if (picked && one) picked = one.id;
  const pick = (look: Look) => {
    picked = look.id;
    pickedStore = new WeakRef(look.store);
    setTurn((turn) => turn + 1);
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = { ArrowDown: 1, ArrowUp: -1 }[event.key];
    if (!step || !one) return;
    event.preventDefault();
    const next = (looks.indexOf(one) + step + looks.length) % looks.length;
    pick(looks[next]!);
    list.current?.querySelectorAll("button")[next]?.focus();
  };

  if (!one) {
    return (
      <section class="p" aria-label="Persist" data-theme={theme}>
        <div class="nobody">
          <strong>No saved stores here yet</strong>A store shows up as soon as
          Persist looks after it. That needs{" "}
          <code class="mono">@stainless-code/persist</code> 0.7 or newer, and a
          development build.
        </div>
      </section>
    );
  }
  const { answer, sub } = answerOf(looks);
  // Not any more once the app has saved again, let go of the store, or changed the user.
  const canUndo =
    removed &&
    looks.some(
      (look) =>
        look.store === removed.store &&
        look.name === removed.name &&
        !look.saved,
    );
  return (
    <section class="p" aria-label="Persist" data-theme={theme}>
      <div class="w">
        <div class="head">
          <div role="status">
            <div class="answer">
              <span>Will it survive a reload? </span>
              {answer}
            </div>
            <p class="sub">
              <Text>{sub}</Text>
            </p>
          </div>
          <fieldset class="try">
            <legend>What if the storage</legend>
            <div class="switch">
              {MODES.map(([mode, label]) => (
                <label key={mode} data-bad={mode === "works" ? undefined : ""}>
                  <input
                    type="radio"
                    name="persist-storage"
                    checked={desk.mode() === mode}
                    onChange={() => {
                      desk.pretend(mode);
                      setTurn((turn) => turn + 1);
                    }}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
        </div>
        <div class="stores">
          <div class="list">
            <div
              ref={list}
              class="axle"
              role="listbox"
              aria-label="Your stores"
              onKeyDown={onKeyDown}
            >
              {looks.map((look) => (
                <button
                  key={look.id}
                  type="button"
                  role="option"
                  aria-selected={look === one}
                  tabIndex={look === one ? 0 : -1}
                  class={`row ${look.state}`}
                  onClick={() => pick(look)}
                >
                  <span class="ring" aria-hidden="true">
                    {holesOf(look.print).map((isOpen, hole) => (
                      <i key={hole} class={isOpen ? "on" : ""} />
                    ))}
                  </span>
                  <span>
                    <strong>{look.name}</strong>
                    <small
                      class={
                        look.state === "failed"
                          ? "bad"
                          : ["waiting", "partly"].includes(look.state)
                            ? "wait"
                            : ""
                      }
                    >
                      {look.short}
                    </small>
                  </span>
                </button>
              ))}
            </div>
          </div>
          <Store
            key={one.id}
            desk={desk}
            look={one}
            onRemove={() => {
              void desk.remove(one).then((isGone) => {
                if (isGone) setRemoved(one);
              });
            }}
          />
        </div>
        <div class="log">
          {canUndo && (
            <div class="toast" role="status">
              Deleted {removed.name}
              <button
                type="button"
                onClick={() => {
                  setRemoved(undefined);
                  void desk.restore(removed);
                }}
              >
                Undo
              </button>
            </div>
          )}
          <Log desk={desk} />
        </div>
      </div>
    </section>
  );
};

const roots = new WeakMap<HTMLElement, HTMLElement>();
let theDesk: Desk | undefined;

const addStyle = (shadow: ShadowRoot, { defaultView }: Document) => {
  // This one stays when the shell moves the panel to a window of its own.
  const element = shadow.ownerDocument.createElement("style");
  element.textContent = style;
  shadow.prepend(element);
  // A strict `Content-Security-Policy` blocks it, but not this one.
  if (!element.sheet && defaultView?.CSSStyleSheet) {
    const sheet = new defaultView.CSSStyleSheet();
    sheet.replaceSync(style);
    shadow.adoptedStyleSheets = [sheet];
  }
};

/** Draw into an element of the shell, in a shadow root: no style gets in or out. */
export const mount = (element: HTMLElement, props: PanelProps): void => {
  let root = roots.get(element);
  if (!root) {
    const { ownerDocument } = element;
    const host = ownerDocument.createElement("div");
    host.style.height = "100%";
    const shadow = host.attachShadow({ mode: "open" });
    root = ownerDocument.createElement("div");
    root.style.height = "100%";
    shadow.append(root);
    element.append(host);
    addStyle(shadow, ownerDocument);
    roots.set(element, root);
  }
  theDesk ??= createDesk();
  render(<Panel {...props} desk={theDesk} />, root);
};

export const unmount = (element: HTMLElement): void => {
  const root = roots.get(element);
  if (!root) return;
  render(null, root);
  roots.delete(element);
  (root.getRootNode() as ShadowRoot).host.remove();
};
