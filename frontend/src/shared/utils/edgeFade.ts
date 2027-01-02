/** How many straight pieces draw the curve. */
const PIECES = 12;

/** From 1 to 0, level at both ends. */
function opacityAt(position: number): number {
  return 1 - position ** 3 * (position * (6 * position - 15) + 10);
}

/**
 * The mask of a solid strip that lets content fade out into the edge it sits
 * on, towards `to`. A straight ramp changes at full speed from its first pixel,
 * so a line shows where it starts over a dark poster (Tony, 2027-01-01); this
 * curve starts and ends level, so no end of it can be seen.
 */
export function edgeFadeMask(to: "top" | "bottom"): string {
  const stops = Array.from({ length: PIECES + 1 }, (_, piece) => {
    const position = piece / PIECES;
    return `rgb(0 0 0 / ${opacityAt(position).toFixed(3)}) ${(position * 100).toFixed(1)}%`;
  });
  return `linear-gradient(to ${to}, ${stops.join(", ")})`;
}
