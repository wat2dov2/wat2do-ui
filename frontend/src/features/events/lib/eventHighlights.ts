import { drawnTitleSvg } from "@/features/events/lib/titleSvg";
import { recursAtLeastThreeWeeks } from "@/features/search/api/searchService";
import { eventNonClubKind, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { controlBox } from "@/shared/config/controlBox";
import type { Event } from "@/shared/types";
import { getPrimaryOccurrence, hasActiveEventOccurrence, isWithinNewWindow } from "@/shared/utils/date";
import { getUniqueEvents } from "@/shared/utils/event";

/** What the events page shows above its grid, cut from the events still on. */
export interface EventHighlights {
  /** The featured row at the top of the page, most important first. */
  featured: Event[];
  /** Events their clubs announced within the "new" window, newest first; often none on a quiet day. */
  fresh: Event[];
  /** "Networking events": events with a career element (`employers_on_campus`). */
  career: Event[];
  /** "Competitions": hackathons, case and pitch competitions, tournaments and contests (`competition`). */
  competition: Event[];
  /** "Free food": events with free food on campus (`free_food_on_campus`). */
  food: Event[];
}

/** The topic rows below the featured and new rows, each the same flag as its quick filter. */
const TOPIC_ROWS = {
  career: (event: Event) => event.employers_on_campus === true,
  competition: (event: Event) => event.competition === true,
  food: (event: Event) => event.free_food_on_campus === true,
} as const satisfies Record<string, (event: Event) => boolean>;

/** Verified (claimed) clubs' events first, as the featured row orders them; each group keeps its order. */
function verifiedFirst(events: readonly Event[]): Event[] {
  return [...events.filter(event => event.verified === true), ...events.filter(event => event.verified !== true)];
}

interface UpcomingEvent {
  event: Event;
  /** The start of its next (or current) occurrence. */
  startMs: number;
}

/** The events still on at `nowMs`, each once, soonest first; cancelled ones are out. */
export function soonestEvents(events: readonly Event[], nowMs: number): UpcomingEvent[] {
  const now = new Date(nowMs);
  return getUniqueEvents([...events])
    .filter(event => !event.cancelled && hasActiveEventOccurrence(event, nowMs))
    .map((event): UpcomingEvent => ({
      event,
      startMs: Date.parse(getPrimaryOccurrence(event, now)?.dtstart_utc ?? "") || Number.POSITIVE_INFINITY,
    }))
    .sort((a, b) => a.startMs - b.startMs || a.event.id - b.event.id);
}

/**
 * Points an event earns toward topping up the featured row, one entry per
 * signal the feed carries: employers on campus weigh most, then competitions
 * and varsity games, the one-off events students regret missing; each
 * co-hosting club (up to two) marks a bigger, joint event.
 */
const FEATURED_SIGNALS: ReadonlyArray<readonly [points: number, earned: (event: Event) => number]> = [
  [2, event => Number(event.employers_on_campus === true)],
  [1, event => Number(event.competition === true)],
  [1, event => Number(event.sports_game === true)],
  [1, event => Math.min(event.cohosts?.length ?? 0, 2)],
];

function featuredScore(event: Event): number {
  return FEATURED_SIGNALS.reduce((score, [points, earned]) => score + points * earned(event), 0);
}

/**
 * The featured row's events: every event Wat2Do featured that is still on and
 * has a poster, those of verified clubs (clubs that onboarded) first, each
 * group soonest first. A school with fewer than `featuredCount` of them tops
 * the row up with one-off events that start within the window, ranked by their
 * signals, then soonest first, one per club. Only events whose title is drawn
 * (`drawnTitleSvg`) join the row (Tony, 2026-12-10: every featured card shows
 * its poster's lettering): the API's title worker draws the featured events and
 * the ones that top up each school's row before they can show here. The feed
 * carries an event's drawing only while it may be featured (promotable, one-off
 * or two-day, with a showable poster: `featurable_event!` in
 * `rust/src/api/events/store.rs`), so an event drawn before it stopped being
 * promotable never tops the row up (Tony, 2026-12-12).
 */
function pickFeaturedEvents(soonestFirst: readonly UpcomingEvent[], nowMs: number): Event[] {
  const { featuredCount, featuredWindowMs } = controlBox.eventDiscovery.highlights;
  const featured = soonestFirst
    .map(({ event }) => event)
    .filter(event => event.featured === true && Boolean(event.source_image_url) && drawnTitleSvg(event) !== null);
  const picked = verifiedFirst(featured);
  if (picked.length >= featuredCount) return picked;

  const clubOf = (event: Event) => event.club_id != null ? `id:${event.club_id}` : `name:${event.club ?? event.id}`;
  const clubs = new Set(picked.map(clubOf));
  const candidates = soonestFirst
    .filter(({ event, startMs }) =>
      event.featured !== true
      && startMs <= nowMs + featuredWindowMs
      && Boolean(event.source_image_url)
      && drawnTitleSvg(event) !== null
      && !recursAtLeastThreeWeeks(event))
    .map(({ event }) => ({ event, score: featuredScore(event) }))
    // Stable: equal scores keep their soonest-first order.
    .sort((a, b) => b.score - a.score);
  for (const { event } of candidates) {
    if (picked.length >= featuredCount) break;
    if (clubs.has(clubOf(event))) continue;
    clubs.add(clubOf(event));
    picked.push(event);
  }
  return picked;
}

/**
 * The events page's highlights as of `nowMs`. The server cuts them into the
 * page's first screen and the browser cuts them again from the complete feed,
 * through this one function, so both draw the same highlights. For a reader
 * trying campus events out (`nonClubs`, `useNonClubHosts`), the featured
 * and new rows are cut from club events alone (Tony, 2026-12-23).
 */
export function buildEventHighlights(events: readonly Event[], nowMs: number, nonClubs: NonClubHosts | null = null): EventHighlights {
  const now = new Date(nowMs);
  const soonestFirst = soonestEvents(events, nowMs);
  const { rowCardCount } = controlBox.eventDiscovery.highlights;
  const clubEvents = soonestFirst.filter(({ event }) => eventNonClubKind(event, nonClubs) === null);
  const featured = pickFeaturedEvents(clubEvents, nowMs);
  const shown = new Set(featured.map(event => event.id));
  const upcoming = soonestFirst.map(({ event }) => event);
  // A topic row: its events, verified clubs' first, each group soonest first.
  const topicRow = (matches: (event: Event) => boolean) => verifiedFirst(upcoming.filter(matches)).slice(0, rowCardCount);

  return {
    featured,
    // What is new, the same as the New badge, that the featured row doesn't already show.
    fresh: clubEvents
      .map(({ event }) => event)
      .filter(event => !shown.has(event.id) && isWithinNewWindow(event.announced_at, now))
      .sort((a, b) => Date.parse(b.announced_at ?? "") - Date.parse(a.announced_at ?? "") || b.id - a.id)
      .slice(0, rowCardCount),
    career: topicRow(TOPIC_ROWS.career),
    competition: topicRow(TOPIC_ROWS.competition),
    food: topicRow(TOPIC_ROWS.food),
  };
}

/**
 * The server's cut of the highlights, for a reader trying campus events out:
 * it knows no reader, so the events no club runs leave its featured and new rows
 * here. Every other reader (null) gets them as cut.
 */
export function withoutNonClubEvents(highlights: EventHighlights, nonClubs: NonClubHosts | null): EventHighlights {
  if (nonClubs === null) return highlights;
  const clubEvents = (events: Event[]) => events.filter(event => eventNonClubKind(event, nonClubs) === null);
  return { ...highlights, featured: clubEvents(highlights.featured), fresh: clubEvents(highlights.fresh) };
}
