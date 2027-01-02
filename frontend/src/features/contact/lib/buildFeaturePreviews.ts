import { PREVIEW_COUNTS, type EventPreview, type FeaturePreviews, type MonthPreview, type PositionPreview } from "@/features/contact/lib/featurePreviews";
import type { PlaceCount } from "@/features/events/lib/campusPicture";
import { projectToWorld } from "@/features/events/lib/campusWorldGeometry";
import { buildEventHighlights, soonestEvents } from "@/features/events/lib/eventHighlights";
import { closingSoonest, isPositionOpen } from "@/features/positions/lib/positionDates";
import { controlBox } from "@/shared/config/controlBox";
import { buildingAliases, placeMatcher, type CampusBuilding } from "@/shared/lib/campusBuildings";
import type { Club, Event, Position } from "@/shared/types";
import { addCalendarDays, daysWithoutHour, getPrimaryOccurrence, schoolCalendarDate } from "@/shared/utils/date";
import { tileImage } from "@/shared/utils/media";

/** As many colours as a day of the small calendar has room for. */
const DAY_CATEGORIES = 4;
/** Words that fit their line in a card, which go before longer ones. */
const SHORT = { title: 42, place: 30, role: 24 } as const;
/** From this close to its end, a month has little left to show, so the next one is shown. */
const MONTH_ENDS_IN_DAYS = 7;

const clubOf = (event: Event) => event.club_id ?? event.club ?? event.id;

/** `items` with the ones `isBetter` first, each group in its own order. */
function firstThose<T>(items: readonly T[], isBetter: (item: T) => boolean): T[] {
  return [...items.filter(isBetter), ...items.filter((item) => !isBetter(item))];
}

/** The first of `items` for each `keyOf`. */
function oneEach<T>(items: readonly T[], keyOf: (item: T) => unknown): T[] {
  const seen = new Set<unknown>();
  return items.filter((item) => !seen.has(keyOf(item)) && seen.add(keyOf(item)));
}

/** The school's events worth showing, best first and one per club: the events page's featured ones, then the soonest. */
function showableEvents(events: readonly Event[], nowMs: number): Event[] {
  const upcoming = soonestEvents(events, nowMs).map(({ event }) => event);
  const ranked = oneEach([...buildEventHighlights(events, nowMs).featured, ...upcoming], ({ id }) => id).filter(({ location }) => location);
  const isShort = (event: Event) => event.title.length <= SHORT.title && event.location!.length <= SHORT.place;
  return oneEach(firstThose(firstThose(ranked, isShort), (event) => Boolean(event.source_image_url)), clubOf);
}

/** How many events each building has, where the map puts them: in the building an event's place names, else in the one at its point. */
function countByBuilding(events: readonly Event[], buildings: readonly (CampusBuilding & { lat: number; lng: number })[]): PlaceCount[] {
  const namedIn = placeMatcher(buildingAliases(buildings));
  const snapMetres = controlBox.eventDiscovery.views.campus_world.place_snap_metres;
  const counts = new Map<string, number>();
  for (const { location, map_coordinates: point } of events) {
    const nearest = point && buildings
      .map(({ id, lat, lng }) => ({ id, metres: Math.hypot(...projectToWorld(point[1], point[0], [lat, lng])) }))
      .reduce<{ id: string; metres: number } | null>((best, one) => (one.metres < (best?.metres ?? snapMetres) ? one : best), null);
    const id = namedIn(location ?? "") ?? nearest?.id;
    if (id) counts.set(id, (counts.get(id) ?? 0) + 1);
  }
  return [...counts].map(([id, count]) => ({ id, count })).sort((a, b) => b.count - a.count);
}

function monthOf(events: readonly Event[], nowMs: number, timeZone: string): MonthPreview {
  const shown = addCalendarDays(schoolCalendarDate(nowMs, timeZone), MONTH_ENDS_IN_DAYS);
  const [year, month] = [shown.getUTCFullYear(), shown.getUTCMonth()];
  const days: Record<number, string[]> = {};
  for (const { category, occurrences } of events) {
    for (const { dtstart_utc } of occurrences ?? []) {
      const day = schoolCalendarDate(Date.parse(dtstart_utc), timeZone);
      if (!category || day.getUTCFullYear() !== year || day.getUTCMonth() !== month) continue;
      const categories = days[day.getUTCDate()] ??= [];
      if (categories.length < DAY_CATEGORIES && !categories.includes(category)) categories.push(category);
    }
  }
  return { year, month, days };
}

function eventPreview(event: Event, nowMs: number): EventPreview {
  const next = getPrimaryOccurrence(event, new Date(nowMs));
  return {
    id: event.id,
    title: event.title,
    location: event.location ?? "",
    occurrences: next ? [{ dtstart_utc: next.dtstart_utc, dtend_utc: next.dtend_utc, day_ends_utc: next.day_ends_utc }] : [],
    image: tileImage(event.source_image_url, event.club_logo_url),
  };
}

function positionPreviews(positions: readonly Position[], nowMs: number, timeZone: string): PositionPreview[] {
  const open = positions.filter((position) => isPositionOpen(position, timeZone, nowMs));
  const ranked = oneEach([...closingSoonest(open), ...open], ({ id }) => id);
  return oneEach(firstThose(ranked, ({ title, club_name }) => title.length <= SHORT.role && club_name.length <= SHORT.place), ({ club_id }) => club_id)
    .slice(0, PREVIEW_COUNTS.positions)
    .map(({ id, title, club_name, club_logo_url, is_active, source_gone, deadline_at, deadline_date, added_at }) =>
      ({ id, title, club_name, club_logo_url, is_active, source_gone, deadline_at, deadline_date, added_at }));
}

interface PreviewSource {
  /** The school's events still on, soonest first. */
  events: readonly Event[];
  clubs: readonly Club[] | null;
  positions: readonly Position[] | null;
  buildings: readonly (CampusBuilding & { lat: number; lng: number })[];
  timeZone: string;
  nowMs: number;
}

/** What the About page's cards show of a school: its own events, clubs and open positions, never made-up ones. */
export function buildFeaturePreviews({ events, clubs, positions, buildings, timeZone, nowMs }: PreviewSource): FeaturePreviews {
  const showable = showableEvents(events, nowMs);
  const preview = (event: Event | undefined) => (event ? eventPreview(event, nowMs) : null);
  const startOf = (event: Event) => Date.parse(getPrimaryOccurrence(event, new Date(nowMs))?.dtstart_utc ?? "");
  const listed = showable.slice(0, PREVIEW_COUNTS.events).sort((a, b) => startOf(a) - startOf(b));
  const hasHour = (event: Event) => {
    const next = getPrimaryOccurrence(event, new Date(nowMs));
    return next !== null && daysWithoutHour(next, timeZone) === null;
  };
  const withLogo = clubs?.filter((club) => club.logo_url).sort((a, b) => (b.event_count ?? 0) - (a.event_count ?? 0)) ?? [];

  return {
    events: listed.map((event) => eventPreview(event, nowMs)),
    month: monthOf(events, nowMs, timeZone),
    places: countByBuilding(events, buildings),
    positions: positions && positionPreviews(positions, nowMs, timeZone),
    clubs: clubs && { count: clubs.length, logos: withLogo.slice(0, PREVIEW_COUNTS.logos).map((club) => club.logo_url!) },
    // One the list does not show, while the school has another.
    poster: preview([...showable.slice(PREVIEW_COUNTS.events), ...listed].find((event) => event.source_image_url) ?? listed[0]),
    reminder: preview([...listed, ...showable].find(hasHour)),
  };
}
