/** Ties the drum, the field and the counter to what Persist saved. */
import { BYTES, COLUMNS, createDrum, spinTo, toBytes } from "./drum";
import type { Byte, View } from "./drum";
import { createMemory, encode, FIRST } from "./memory";

const BITS = BYTES * 8;
/** The turn in which the start of the text looks at you. */
const REST = spinTo(0.42);

const place = (width: number, height: number): View =>
  width > 960
    ? {
        x: width * 0.5 + Math.min(width, 1700) * 0.17,
        y: Math.max(64, height * 0.09) + Math.min(height, 1000) * 0.235,
        cell: Math.min(height * 0.0255, width * 0.0185),
        yaw: 0.6,
        roll: 0.075,
      }
    : {
        x: width * 0.1 + Math.min(width * 0.0335, 22) * 25,
        y: 76 + Math.min(width * 0.3, 200),
        cell: Math.min(width * 0.0335, 22),
        yaw: 0.6,
        roll: 0.075,
      };

/** A number on its way to another one, with its own start. */
const createTracks = (count: number) => {
  const from = new Float32Array(count);
  const to = new Float32Array(count);
  const start = new Float64Array(count);
  const now = new Float32Array(count);
  return {
    now,
    aim(index: number, value: number, at: number) {
      if (to[index] === value) return;
      from[index] = now[index]!;
      to[index] = value;
      start[index] = at;
    },
    jump() {
      now.set(to);
      from.set(to);
    },
    /** Whether something still moves. */
    step(time: number, length: number): boolean {
      let moves = false;
      for (let index = 0; index < count; index++) {
        const share = Math.min(Math.max((time - start[index]!) / length, 0), 1);
        const eased = 1 - (1 - share) ** 3;
        now[index] = from[index]! + (to[index]! - from[index]!) * eased;
        if (share < 1 && from[index] !== to[index]) moves = true;
      }
      return moves;
    },
  };
};

export const startDrum = (section: HTMLElement): void => {
  const canvas = section.querySelector("canvas")!;
  const find = <T extends HTMLElement>(name: string) =>
    section.querySelector<T>(`[data-${name}]`)!;
  const note = find<HTMLInputElement>("note");
  const status = find("status");
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stop = new AbortController();
  const { signal } = stop;

  const { body, answer } = section.dataset;
  const font = getComputedStyle(note).fontFamily;
  const drum = createDrum(canvas, { body: body!, answer: answer! }, font);
  section.toggleAttribute("data-flat", drum === undefined);

  const open = createTracks(BITS);
  const lit = createTracks(BITS);
  let bytes: Byte[] = [];
  let spin = calm ? REST : REST - 0.9;
  let speed = 0;
  let glow = 0;
  let bright = 0;
  let held = false;
  let frame = 0;
  let last = 0;

  const paint = (time: number): void => {
    frame = 0;
    const step = Math.min((time - last) / 1000, 0.05);
    last = time;
    const moves = [open.step(time, 260), lit.step(time, 420)].some(Boolean);
    if (!held) {
      // Rolls out, and then comes back to the text.
      speed += (REST - spin) * 26 * step - speed * 6.5 * step;
      spin += speed * step;
    }
    glow += (bright - glow) * Math.min(step * 5, 1);
    const turns =
      held || Math.abs(speed) > 0.001 || Math.abs(REST - spin) > 0.001;
    if (calm) {
      open.jump();
      lit.jump();
      if (!held) spin = REST;
      glow = bright;
    }
    drum?.setBits(open.now, lit.now);
    const dark = document.documentElement.dataset.theme === "dark";
    drum?.draw(
      place(canvas.clientWidth, canvas.clientHeight),
      spin,
      glow,
      dark,
    );
    if (!calm && (moves || turns || Math.abs(bright - glow) > 0.004)) ask();
  };
  const ask = (): void => {
    if (frame === 0) frame = requestAnimationFrame(paint);
  };

  /** Moves the plugs to these bytes. The changed ones start one after the other. */
  const show = (raw: string, isLit: boolean): void => {
    const next = toBytes(raw).slice(0, BYTES);
    const time = performance.now();
    const isFirst = bytes.length === 0;
    for (let index = 0; index < BYTES; index++) {
      const value = next[index]?.value ?? 0;
      const delay = isFirst && !calm ? (index % COLUMNS) * 16 + 120 : 0;
      for (let bit = 0; bit < 8; bit++) {
        const on = (value >> (7 - bit)) & 1;
        open.aim(index * 8 + bit, on, time + delay + bit * 8);
        lit.aim(index * 8 + bit, isLit ? 1 : 0, time + delay + bit * 8 + 60);
      }
    }
    bytes = next;
    drum?.setText(next);
    bright = isLit ? 1 : 0;
    ask();
  };

  const say = (raw: string | null): void => {
    const { reloads } = memory.get();
    const size = `${new TextEncoder().encode(raw ?? "").length} bytes`;
    find("where").textContent =
      raw === null
        ? "An example. Type your own."
        : `${size} in this browser’s IndexedDB`;
    find("reloads").textContent = String(reloads);
    find("reloads-text").textContent =
      `${reloads === 1 ? "reload" : "reloads"} survived. Try ${reloads === 0 ? "one" : "another"}.`;
    find("clear").hidden = raw === null;
  };

  let stored: string | null = null;
  const memory = createMemory((raw) => {
    stored = raw;
    // The state follows in the same turn of the event loop.
    setTimeout(update);
  });
  const update = (): void => {
    if (signal.aborted || !memory.signal.isHydrated()) return;
    // Not while you type, except when it was cleared.
    if (stored === null || document.activeElement !== note)
      note.value = memory.get().note;
    show(stored ?? encode(FIRST, Date.now()), true);
    say(stored);
  };
  memory.onChange(update);

  const countReload = (): void => {
    const [visit] = performance.getEntriesByType("navigation");
    const page = window as { persistCounted?: true };
    // Once for each load: coming back from another page is no reload.
    if (page.persistCounted) return;
    page.persistCounted = true;
    const { type } = visit as PerformanceNavigationTiming;
    if (type === "reload" && stored !== null)
      memory.set({ reloads: memory.get().reloads + 1 });
  };
  const ready = memory.signal.subscribeHydrated(() => {
    if (!memory.signal.isHydrated()) return;
    ready();
    countReload();
    update();
  });

  note.addEventListener("input", () => memory.set({ note: note.value }), {
    signal,
  });
  find("reload").addEventListener(
    "click",
    async () => {
      memory.set({ note: note.value });
      await memory.settled();
      bright = 0;
      const time = performance.now();
      for (let index = 0; index < BITS; index++) lit.aim(index, 0, time);
      if (!calm) speed = -7;
      ask();
      setTimeout(() => location.reload(), calm ? 0 : 420);
    },
    { signal },
  );
  find("clear").addEventListener(
    "click",
    async () => {
      await memory.clear();
      status.textContent = "Cleared. Nothing is saved now.";
      note.focus();
    },
    { signal },
  );

  // Turn it by hand.
  let from = 0;
  canvas.addEventListener(
    "pointerdown",
    (event) => {
      held = true;
      from = event.clientY;
      canvas.setPointerCapture(event.pointerId);
      ask();
    },
    { signal },
  );
  canvas.addEventListener(
    "pointermove",
    (event) => {
      if (!held) return;
      const { cell } = place(canvas.clientWidth, canvas.clientHeight);
      const turn = (from - event.clientY) / (cell * 8.36);
      from = event.clientY;
      spin += turn;
      speed = turn * 60;
      ask();
    },
    { signal },
  );
  for (const end of ["pointerup", "pointercancel"] as const)
    canvas.addEventListener(end, () => ((held = false), ask()), { signal });

  const fit = (): void => {
    const ratio = Math.min(devicePixelRatio, 2);
    drum?.resize(canvas.clientWidth, canvas.clientHeight, ratio);
    ask();
  };
  const sizes = new ResizeObserver(fit);
  sizes.observe(canvas);
  const themes = new MutationObserver(ask);
  themes.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  void document.fonts.load(`700 40px ${font}`).then(() => {
    drum?.setText(bytes);
    ask();
  });

  document.addEventListener(
    "astro:before-swap",
    () => {
      stop.abort();
      memory.destroy();
      sizes.disconnect();
      themes.disconnect();
      cancelAnimationFrame(frame);
    },
    { once: true },
  );
};
