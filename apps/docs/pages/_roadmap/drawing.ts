/** The drum of /roadmap, taken apart into rings on an axle, seen a little from the left. */
import { parts } from "./parts";
import type { Part } from "./parts";

const RING = { width: 118, radius: 150 };
const GAP = 34;
/** Half the width of the round side, as we see it from the left. */
const SIDE = 36;
const COLUMNS = 8;
const LEFT = 96;
/** From the top of the drum to its front, one for each bit of a letter. */
const ROWS = Array.from({ length: 8 }, (_, bit) => -74 + bit * 13.4);
const NAME_ANGLE = 38;
/** The rows below the name, which are empty as on the drum of the home page. */
const EMPTY_ROWS = [55, 68, 80];

export interface Hole {
  x: number;
  y: number;
  /** Lower near the edge, where the steel turns away. */
  height: number;
  kind: "open" | "closed" | "pencil";
}

export interface Drawing {
  part: Part;
  x: number;
  body: string;
  axle: { x: number; width: number; isPencil: boolean };
  holes: Hole[];
  letters: { x: number; letter: string }[];
}

const round = (value: number) => Math.round(value * 10) / 10;
const radians = (degrees: number) => (degrees * Math.PI) / 180;
/** Where a point of the ring is: `column` along the axle, `angle` around it. */
const place = (x: number, column: number, angle: number) => ({
  x: round(
    x +
      ((column + 0.75) * RING.width) / (COLUMNS + 0.5) +
      Math.cos(radians(angle)) * SIDE,
  ),
  y: round(Math.sin(radians(angle)) * RING.radius),
  height: round(0.6 + 4.6 * Math.cos(radians(angle))),
});

const holesOf = ({ name, state }: Part, x: number): Hole[] => {
  const start = Math.floor((COLUMNS - name.length) / 2);
  return Array.from({ length: COLUMNS }, (_, column) => {
    const letter = name.charCodeAt(column - start) || 0;
    const byte = ROWS.map((angle, bit): Hole | undefined => {
      const isOpen = ((letter >> (7 - bit)) & 1) === 1;
      if (state === "idea" && !isOpen) return undefined;
      const kind = state === "idea" ? "pencil" : isOpen ? "open" : "closed";
      return { ...place(x, column, angle), kind };
    });
    const empty = EMPTY_ROWS.map((angle): Hole | undefined =>
      state === "idea"
        ? undefined
        : { ...place(x, column, angle), kind: "closed" },
    );
    return [...byte, ...empty].filter((hole) => hole !== undefined);
  }).flat();
};

const draw = (part: Part, order: number): Drawing => {
  const { width, radius } = RING;
  const x = LEFT + order * (width + GAP);
  const start = Math.floor((COLUMNS - part.name.length) / 2);
  return {
    part,
    x,
    body: `M${x} ${-radius}h${width}a${SIDE} ${radius} 0 0 1 0 ${2 * radius}h${-width}a${SIDE} ${radius} 0 0 0 0 ${-2 * radius}`,
    axle: {
      // The first piece comes from the edge of the drawing.
      x: order === 0 ? 0 : x - GAP - 8,
      width: order === 0 ? x : GAP + 8,
      isPencil: part.state === "idea",
    },
    holes: holesOf(part, x),
    letters: [...part.name].map((letter, index) => ({
      letter,
      x: place(x, start + index, NAME_ANGLE).x,
    })),
  };
};

export const nameHeight = round(
  Math.sin(radians(NAME_ANGLE)) * RING.radius + 6,
);
/** From the right to the left: a ring covers the one behind it. */
export const drawings = parts.map(draw).reverse();
export const ring = { ...RING, side: SIDE };
export const viewBox = [
  0,
  -RING.radius - 26,
  LEFT + parts.length * (RING.width + GAP) + 26,
  2 * RING.radius + 62,
].join(" ");
