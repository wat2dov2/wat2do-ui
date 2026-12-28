import { floorCount } from "@/shared/utils/count";

/** A floored count, with a "+" when it stands for more: 19,690 reads "19,600+", while 151 reads "151". */
export function formatLandingCount(count: number, locale: string): string {
  const floored = floorCount(count);
  const text = floored.toLocaleString(locale);
  return floored < count ? `${text}+` : text;
}
