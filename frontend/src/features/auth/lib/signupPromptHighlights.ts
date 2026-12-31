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
  /**
   * Up to `posterCount` posters of different events to come, soonest first: one a club,
   * and a club's second only where too few clubs have one.
   */
  posters: SignupPromptPoster[];
}

/** What the sign-up popup shows of a school's events feed as of `now`. */
export function signupPromptHighlights(
  events: readonly Event[],
  now: number,
  posterCount: number,
): SignupPromptHighlights {
  const active = events.filter((event) => hasActiveEventOccurrence(event, now));
  const titles = new Set<string>();
  const clubs = new Set<string | null>();
  const firstOfClub: SignupPromptPoster[] = [];
  const laterOfClub: SignupPromptPoster[] = [];
  for (const { title, club, source_image_url: image, ig_handle } of active) {
    if (!image || titles.has(title)) continue;
    titles.add(title);
    (clubs.has(club) ? laterOfClub : firstOfClub).push({
      src: posterThumbnailUrl(image),
      fallbackSrc: image,
      handle: ig_handle ?? null,
    });
    clubs.add(club);
  }
  return {
    eventCount: active.length,
    posters: [...firstOfClub, ...laterOfClub].slice(0, posterCount),
  };
}
