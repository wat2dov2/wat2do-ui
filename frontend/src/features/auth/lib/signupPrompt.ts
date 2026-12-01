import type { Event } from "@/shared/types";
import { hasActiveEventOccurrence } from "@/shared/utils/date";
import { posterThumbnailUrl } from "@/shared/utils/media";

/**
 * The pages the prompt covers (Tony, 2026-12-01): the events, clubs and
 * positions lists and an event's or club's own page. Everything else, the
 * landing and login pages, About, the legal pages and the submit forms, stays
 * open; the timer still counts there.
 */
export function signupPromptShowsOn(pathname: string): boolean {
  return /^\/(events|clubs|positions)(\/\d+)?\/?$/.test(pathname);
}

/**
 * Search engines and automated browsers (link previews, our own page films and
 * browser tests) read the site signed out for minutes at a time; none of them
 * can make an account, so the prompt never covers what they see.
 */
export function isAutomatedBrowser(agent: Pick<Navigator, "userAgent" | "webdriver">): boolean {
  return agent.webdriver || /bot|crawl|spider|slurp|preview|headless|lighthouse/i.test(agent.userAgent);
}

/**
 * Browsing time after `elapsedMs` more of it, counting no more than `maxStepMs`
 * at once: a tab the computer slept through comes back with one long gap that
 * nobody spent looking at the site.
 */
export function addBrowsingTime(browsedMs: number, elapsedMs: number, maxStepMs: number): number {
  return browsedMs + Math.min(Math.max(elapsedMs, 0), maxStepMs);
}

export interface SignupPromptPoster {
  /** The poster's stored thumbnail. */
  src: string;
  /** The full poster, loaded when its thumbnail is missing. */
  fallbackSrc: string;
}

export interface SignupPromptHighlights {
  /** Events on now or still to come at the school. */
  eventCount: number;
  /** Up to `posterCount` posters of different events to come, soonest first. */
  posters: SignupPromptPoster[];
}

/** What the prompt shows of a school's events feed as of `now`. */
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
    });
  }
  return { eventCount: active.length, posters };
}
