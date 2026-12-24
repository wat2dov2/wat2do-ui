import { replaceEqualDeep } from "@tanstack/react-query";
import {
  newestAnnouncedEvent,
  type LatestAddedEvent,
  type PaginatedEventsResponse,
} from "@/features/events/api/events.api";
import { defaultHostEvents, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { groupEventsByDateSection } from "@/features/events/lib/eventDateSections";
import { buildEventHighlights, type EventHighlights } from "@/features/events/lib/eventHighlights";
import {
  EMPTY_FILTER_STATE,
  feedFilterAvailability,
  filterStateToStoreValues,
  type FeedFilterAvailability,
} from "@/features/search/api/filterService";
import { filterEvents, sortEvents } from "@/features/search/api/searchService";
import { controlBox } from "@/shared/config/controlBox";
import type { Event } from "@/shared/types";
import { hasActiveEventOccurrence } from "@/shared/utils/date";
import { getUniqueEvents } from "@/shared/utils/event";

/**
 * The start of the events page's default list (no search, no filters, soonest
 * first), cut by the server from the school's complete feed. The page's HTML
 * carries only this; the browser loads the complete feed from the edge right
 * after the page paints and lists from it from then on. Until it arrives, this
 * answers the default list and every other query waits for the feed.
 */
export interface EventFeedFirstScreen {
  /** The default list's first batch of cards, in the order the page shows them. */
  events: Event[];
  /** How many events the default list holds: the page's count. */
  total: number;
  /** The must-know banner and carousel rows above the list. */
  highlights: EventHighlights;
  /** The "new" line above the list. */
  latestAddedEvent: LatestAddedEvent;
  /** What the whole feed offers the filter row (varsity games, campus seasons). */
  filterAvailability: FeedFilterAvailability;
  /** When the list was cut. Until the browser's clock starts, the page reads its chips at this time. */
  listedAtMs: number;
}

const DEFAULT_QUERY = filterStateToStoreValues(EMPTY_FILTER_STATE);

/**
 * The first screen as of `nowMs`, through the same steps the page takes for a
 * reader who has not searched or filtered: filter (the default start drops what
 * has ended, and the default host choice what no club runs, once `nonClubs`
 * tells them apart for everyone), sort, then lay the list out in date sections.
 */
export function buildEventFeedFirstScreen(
  feed: PaginatedEventsResponse,
  school: string,
  getSchoolTimezone: (school: Event["school"]) => string,
  nowMs: number,
  nonClubs: NonClubHosts | null = null,
): EventFeedFirstScreen {
  const stillOnEvents = feed.items.filter((event) => hasActiveEventOccurrence(event, nowMs));
  const listedEvents = sortEvents(
    filterEvents(feed.items, { ...DEFAULT_QUERY, goingEventIds: [], campusSeasonOptions: [], nonClubs, startNowMs: nowMs }, getSchoolTimezone),
    DEFAULT_QUERY,
    nowMs,
  );
  const sections = groupEventsByDateSection(getUniqueEvents(listedEvents), getSchoolTimezone, new Date(nowMs));
  return {
    events: sections
      .flatMap((section) => section.events)
      .slice(0, controlBox.eventDiscovery.initialRenderCount),
    total: listedEvents.length,
    highlights: buildEventHighlights(stillOnEvents, nowMs, nonClubs),
    latestAddedEvent: newestAnnouncedEvent(defaultHostEvents(stillOnEvents, nonClubs), nowMs),
    filterAvailability: feedFilterAvailability(feed.items, school),
    listedAtMs: nowMs,
  };
}

/**
 * The complete feed with the events the server's first screen already drew kept
 * as those same objects whenever they are unchanged, so their cards, which
 * compare their event by identity, are not drawn again when the feed arrives.
 */
export function keepDrawnEvents(
  feed: PaginatedEventsResponse | undefined,
  firstScreen: EventFeedFirstScreen | null,
): PaginatedEventsResponse | undefined {
  if (!feed || !firstScreen) return feed;
  const drawn = new Map<number, Event>();
  for (const event of [...firstScreen.events, ...Object.values(firstScreen.highlights).flat()]) {
    drawn.set(event.id, event);
  }
  const items = feed.items.map((event) => {
    const prior = drawn.get(event.id);
    return prior ? replaceEqualDeep(prior, event) : event;
  });
  return { ...feed, items };
}
