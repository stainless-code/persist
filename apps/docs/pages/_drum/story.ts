/** Turns the drum while you scroll through its story. */
import { BYTES, COLUMNS, createDrum, spinTo, toBytes } from "../_home/drum";
import type { Byte, View } from "../_home/drum";
import { createMemory, encode, FIRST } from "../_home/memory";
import { createTracks } from "../_home/tracks";

const BITS = BYTES * 8;
const REST = 0.42;
/** Closer to the eye than the middle of the drum, so larger. */
const FRONT = 1.157;

/** Written over each other while you scroll. */
const OLD_WORDS = "  2 things in my cart";
const NEW_WORDS = "  3 things in my cart";

/** The two lines of the quote, in the middle of the drum. */
const QUOTE = ["Words remain on the drum", "even if the power is cut off."]
  .map((line) => line.padStart((COLUMNS + line.length) >> 1).padEnd(COLUMNS))
  .join("");

type Shows = "saved" | "nothing" | "quote" | "over" | "letter";
interface Scene {
  shows: Shows;
  /** Which lane is in front. More than one turn is a longer way there. */
  lane: number;
  /** In heights of a usual cell. */
  zoom: number;
  yaw: number;
  roll: number;
  /** The column in the middle of the free side. */
  column?: number;
  /** To the right on a wide screen, in widths of it: room for a large heading. */
  aside?: number;
}

const NOTE_AT = encode(FIRST, 0).indexOf(FIRST.note);
const SCENES: Record<string, Scene> = {
  start: {
    shows: "saved",
    lane: REST,
    zoom: 1,
    yaw: 0.6,
    roll: 0.075,
    aside: 0.2,
  },
  1953: { shows: "nothing", lane: -9.6, zoom: 0.86, yaw: 0.95, roll: 0.3 },
  quote: { shows: "quote", lane: 0.86, zoom: 0.98, yaw: 0.16, roll: 0.03 },
  tape: {
    shows: "over",
    lane: 0.4,
    zoom: 1.3,
    yaw: 0.3,
    roll: 0.05,
    column: 13,
  },
  holes: {
    shows: "letter",
    lane: 0.02,
    zoom: 2.6,
    yaw: 0.12,
    roll: 0,
    column: NOTE_AT,
  },
  saved: {
    shows: "saved",
    lane: 0.3,
    zoom: 1.25,
    yaw: 0.34,
    roll: 0.05,
    column: 14,
  },
  dark: {
    shows: "saved",
    lane: 0.42,
    zoom: 1.12,
    yaw: 0.5,
    roll: 0.06,
    column: 16,
  },
  end: {
    shows: "saved",
    lane: REST,
    zoom: 1,
    yaw: 0.6,
    roll: 0.075,
    aside: 0.2,
  },
};

const mix = (from: number, to: number, share: number) =>
  from + (to - from) * share;
const smooth = (share: number) => share * share * (3 - 2 * share);

export const startStory = (page: HTMLElement): void => {
  const canvas = page.querySelector("canvas")!;
  const chapters = [...page.querySelectorAll<HTMLElement>("[data-chapter]")];
  const marks = [...page.querySelectorAll<HTMLElement>("[data-mark]")];
  const letter = page.querySelector<HTMLInputElement>("[data-letter]")!;
  const holes = [...page.querySelectorAll<HTMLElement>("[data-hole]")];
  const raw = page.querySelector<HTMLElement>("[data-raw]")!;
  const about = page.querySelector<HTMLElement>("[data-about]")!;
  const signalText = page.querySelector<HTMLElement>("[data-signal]")!;
  const calm = matchMedia("(prefers-reduced-motion: reduce)").matches;
  const stop = new AbortController();
  const { signal } = stop;

  const { body, answer } = page.dataset;
  const font = getComputedStyle(raw).fontFamily;
  const drum = createDrum(canvas, { body: body!, answer: answer! }, font);
  page.toggleAttribute("data-flat", drum === undefined);
  const open = createTracks(BITS);
  const lit = createTracks(BITS);
  let saved = encode(FIRST, Date.now());
  let bytes: Byte[] = [];
  let shown = "";
  let isLit = true;
  let glow = 1;
  let frame = 0;

  const textFor = (shows: Shows, isPast: boolean): string => {
    if (shows === "over") return isPast ? NEW_WORDS : OLD_WORDS;
    if (shows === "nothing") return "";
    if (shows === "quote") return QUOTE;
    if (shows === "saved") return saved;
    return " ".repeat(NOTE_AT) + (letter.value || "S");
  };

  const show = (text: string, light: boolean): void => {
    if (text === shown && light === isLit && bytes.length > 0) return;
    const time = performance.now();
    if (text !== shown || bytes.length === 0) {
      // A space around the letter is no byte of it, so nothing else is open.
      bytes = toBytes(text).slice(0, BYTES);
      drum?.setText(bytes);
    }
    const isPadded = text.startsWith(" ") || text === QUOTE;
    for (let index = 0; index < BYTES; index++) {
      const value = bytes[index]?.value ?? 0;
      const isBlank = isPadded && value === 32;
      const wait = calm ? 0 : (index % COLUMNS) * 7;
      for (let bit = 0; bit < 8; bit++) {
        const on = isBlank ? 0 : (value >> (7 - bit)) & 1;
        open.aim(index * 8 + bit, on, time + wait);
        lit.aim(index * 8 + bit, light ? 1 : 0, time + wait);
      }
    }
    shown = text;
    isLit = light;
  };

  /** Where you are: the text in the middle of its place, and how far to the next. */
  const position = (): number => {
    const middle = innerHeight * (innerWidth > 960 ? 0.5 : 0.74);
    const at = chapters.map((chapter) => {
      const { top, height } =
        chapter.firstElementChild!.getBoundingClientRect();
      return top + height / 2 - middle;
    });
    const next = at.findIndex((distance) => distance > 0);
    if (next === 0) return 0;
    if (next === -1) return chapters.length - 1;
    const before = at[next - 1]!;
    return next - 1 + -before / (at[next]! - before);
  };

  const viewOf = (scene: Scene, width: number, height: number): View => {
    const isWide = width > 960;
    const usual = isWide
      ? Math.min(height * 0.0255, width * 0.0172)
      : Math.min(width * 0.0335, 22);
    const cell = usual * scene.zoom;
    const middle = width * (isWide ? 0.68 + (scene.aside ?? 0) : 0.5);
    const column =
      scene.column ?? (isWide || scene.zoom < 1 ? COLUMNS / 2 - 0.5 : 11);
    const away =
      (column + 0.5 - COLUMNS / 2) * cell * FRONT * Math.cos(scene.yaw);
    return {
      x: middle - away * Math.cos(scene.roll),
      y: (isWide ? height * 0.5 : height * 0.29) + away * Math.sin(scene.roll),
      cell,
      yaw: scene.yaw,
      roll: scene.roll,
    };
  };

  const paint = (time: number): void => {
    frame = 0;
    const at = position();
    const index = Math.min(Math.floor(at), chapters.length - 1);
    const way = Math.min(Math.max((at - index - 0.18) / 0.64, 0), 1);
    const share = calm ? Math.round(way) : smooth(way);
    const now = Math.round(at);
    const name = chapters[now]!.dataset.chapter!;
    const from = SCENES[chapters[index]!.dataset.chapter!]!;
    const to =
      SCENES[
        chapters[Math.min(index + 1, chapters.length - 1)]!.dataset.chapter!
      ]!;
    const { clientWidth: width, clientHeight: height } = canvas;
    const [a, b] = [viewOf(from, width, height), viewOf(to, width, height)];

    const isDark = name === "dark" && at - now < 0.22;
    show(textFor(SCENES[name]!.shows, at >= now), !isDark);
    signalText.textContent = isDark
      ? "Waiting for the storage"
      : "Your words are back";
    signalText.toggleAttribute("data-on", !isDark);
    marks.forEach((mark, order) => {
      mark.toggleAttribute("data-on", order <= now);
      if (order === now) mark.setAttribute("aria-current", "step");
      else mark.removeAttribute("aria-current");
    });

    const moves = [open.step(time, 260), lit.step(time, 380)].some(Boolean);
    if (calm) {
      open.jump();
      lit.jump();
    }
    const bright = isLit && shown !== "" ? 1 : 0;
    glow = calm ? bright : glow + (bright - glow) * 0.12;
    drum?.setBits(open.now, lit.now);
    drum?.draw(
      {
        x: mix(a.x, b.x, share),
        y: mix(a.y, b.y, share),
        // By factor, so that a zoom has the same speed all the way.
        cell: a.cell * (b.cell / a.cell) ** share,
        yaw: mix(a.yaw, b.yaw, share),
        roll: mix(a.roll, b.roll, share),
      },
      spinTo(mix(from.lane, to.lane, share)),
      glow,
      document.documentElement.dataset.theme === "dark",
    );
    if (!calm && (moves || Math.abs(bright - glow) > 0.004)) ask();
  };
  const ask = (): void => {
    if (frame === 0) frame = requestAnimationFrame(paint);
  };

  const spell = (): void => {
    const [byte] = toBytes(letter.value || "S");
    holes.forEach((hole, bit) =>
      hole.toggleAttribute("data-on", ((byte!.value >> (7 - bit)) & 1) === 1),
    );
    page.querySelector("[data-byte]")!.textContent = byte!.value
      .toString(2)
      .padStart(8, "0");
    ask();
  };
  letter.addEventListener("focus", () => letter.select(), { signal });
  letter.addEventListener("input", spell, { signal });
  spell();

  const memory = createMemory((text) => {
    saved = text ?? encode(FIRST, Date.now());
    raw.textContent = saved;
    about.textContent =
      text === null
        ? "Nothing is saved yet, so this is an example."
        : "This is yours, from this browser.";
    ask();
  });

  const fit = (): void => {
    drum?.resize(
      canvas.clientWidth,
      canvas.clientHeight,
      Math.min(devicePixelRatio, 2),
    );
    ask();
  };
  const sizes = new ResizeObserver(fit);
  sizes.observe(canvas);
  const themes = new MutationObserver(ask);
  themes.observe(document.documentElement, { attributeFilter: ["data-theme"] });
  addEventListener("scroll", ask, { passive: true, signal });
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
