import type { Event } from "@/shared/types";
import { hasActiveEventOccurrence } from "@/shared/utils/date";
import { posterThumbnailUrl } from "@/shared/utils/media";

export interface SignupPromptPoster {
  /** The poster's stored thumbnail. */
  src: string;
  /** The full poster, loaded when its thumbnail is missing. */
  fallbackSrc: string;
  /** The Instagram account whose post it is, when known. */
  handle: string | null;
}

export interface SignupPromptHighlights {
  /** Events on now or still to come at the school. */
  eventCount: number;
  /** Up to `posterCount` posters of different events to come, soonest first. */
  posters: SignupPromptPoster[];
}

/** What the sign-up popup shows of a school's events feed as of `now`. */
export function signupPromptHighlights(
  events: readonly Event[],
  now: number,
  posterCount: number,
): SignupPromptHighlights {
  const active = events.filter((event) => hasActiveEventOccurrence(event, now));
  const posters: SignupPromptPoster[] = [];
  const seenTitles = new Set<string>();
  for (const event of active) {
    if (posters.length === posterCount) break;
    if (!event.source_image_url || seenTitles.has(event.title)) continue;
    seenTitles.add(event.title);
    posters.push({
      src: posterThumbnailUrl(event.source_image_url),
      fallbackSrc: event.source_image_url,
      handle: event.ig_handle ?? null,
    });
  }
  return { eventCount: active.length, posters };
}
