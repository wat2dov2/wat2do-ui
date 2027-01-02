import type { EventPoster } from "@/shared/services/uploadService";
import { formatPosterTime } from "@/shared/utils/date";

/** One detail to look at after a poster was read. */
export interface PosterDetail {
  field: "date" | "startTime" | "place";
  /** What the form holds for it; null when the poster does not say. */
  value: string | null;
}

/** An event's start without an hour on its poster, which the form holds as midnight. */
const MIDNIGHT = "T00:00";

/** What an event's poster does not say, though the form needs it. */
export function missingEventDetails({ occurrences, location }: EventPoster, locale: string): PosterDetail[] {
  const missing: PosterDetail[] = [];
  if (!occurrences?.length) missing.push({ field: "date", value: null });
  const hourless = occurrences?.find(({ dtstart_local }) => dtstart_local?.endsWith(MIDNIGHT))?.dtstart_local;
  if (hourless) missing.push({ field: "startTime", value: formatPosterTime(hourless, locale) });
  if (!location) missing.push({ field: "place", value: null });
  return missing;
}
