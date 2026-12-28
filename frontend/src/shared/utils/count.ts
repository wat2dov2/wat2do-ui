/**
 * A count cut to three significant figures, always down, so a "more than"
 * claim stays true: 19,690 becomes 19,600, while 151 stays 151.
 */
export function floorCount(count: number): number {
  if (count < 1000) return count;
  const step = 10 ** (Math.floor(Math.log10(count)) - 2);
  return Math.floor(count / step) * step;
}
