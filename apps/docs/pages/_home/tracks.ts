/** A number on its way to another one, with its own start. */
export const createTracks = (count: number) => {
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
