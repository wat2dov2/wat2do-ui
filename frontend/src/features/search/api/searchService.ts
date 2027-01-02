import type { Event } from "@/shared/types";
import type { EventDateFilter } from "@/shared/types/filter.types";
import {
  resolveStartFromMs,
  type CampusSeasonFilterOption,
  type SearchStoreFilterValues,
} from "@/features/search/api/filterService";
import {
  getPrimaryOccurrence,
  hasActiveEventOccurrence,
  hasEventEnded,
  isActiveOrUpcomingOccurrence,
  parseLocalDateValue,
  schoolCalendarDate,
  addCalendarDays,
  localDateTimeToUtc,
} from "@/shared/utils/date";
import { getEventCategory } from "@/shared/utils/event";
import { foldText } from "@/shared/utils/string";
import { searchableText, textSearch } from "@/shared/utils/textSearch";
import { buildingResolver, type CampusBuilding } from "@/shared/lib/campusBuildings";
import { isInHostScope, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";

interface SearchFilters extends Omit<SearchStoreFilterValues, "sortBy" | "sortOrder"> {
  goingEventIds: number[];
  campusSeasonOptions: readonly CampusSeasonFilterOption[];
  /** The school's hosts that are not clubs while the reader tries campus events out (`useNonClubHosts`), else null. */
  nonClubs: NonClubHosts | null;
  /** The moment the default start ("now") stands for: the time the list is drawn at, else the clock. */
  startNowMs?: number | null;
}

type Occurrence = Event["occurrences"][number];

type SortOptions = Pick<SearchStoreFilterValues, "sortBy" | "sortOrder">;

/**
 * What an event is found by: its own words, its clubs' names and Instagram handles, its place, its food
 * and the companies its post or poster names.
 */
function eventSearchNames(event: Event): (string | null | undefined)[] {
  return [
    event.title,
    event.club,
    event.ig_handle,
    event.club_ig,
    ...(event.cohosts ?? []).flatMap(club => [club.club_name, club.ig]),
    event.location,
    ...(event.food ?? []),
    ...(event.companies ?? []),
  ];
}

/**
 * The place a location names, compared by its letters and digits alone, so
 * spellings of one place ("ML 354", "ml354", "Café" and "Cafe") are one choice.
 */
export function locationKey(location: string): string {
  return foldText(location).replace(/[^\p{L}\p{N}]+/gu, "");
}

/** A building's value in the location filter; any other value is a place's own text. */
const BUILDING_CHOICE = "building:";

export function buildingLocationValue(buildingId: string): string {
  return `${BUILDING_CHOICE}${buildingId}`;
}

/** How a chosen location value compares: a building by its id, a place's text by its letters and digits. */
export function locationChoiceKey(value: string): string {
  return value.startsWith(BUILDING_CHOICE) ? value : locationKey(value);
}

/** What the filter calls a building: its code and name ("MC (Mathematics & Computer)"). */
function buildingLabel(building: CampusBuilding): string {
  const name = building.name.replace(/\s+Building$/i, "");
  return building.code ? `${building.code} (${name})` : name;
}

/** One place the location filter offers, and how many events are there. */
export interface LocationOption {
  /** What choosing it keeps: a building's value, or the place's text in its most used spelling. */
  value: string;
  /** `locationChoiceKey` of the value. */
  key: string;
  label: string;
  count: number;
  /** A place no building in the school's table names, listed under "Other places"; false for a school without a table. */
  other: boolean;
  /** What the search reads besides the label: a building's name, code and other names. */
  searchText: string;
}

/** The location filter's key for an event's place: its building's at a school with a building table, else its text's. */
function eventLocationKeys(event: Event): string[] {
  const label = event.location?.replace(/\s+/g, " ").trim() ?? "";
  const building = label ? buildingResolver(event.school)?.resolve(label) : null;
  return building ? [buildingLocationValue(building.id), locationKey(label)] : [locationKey(label)];
}

/**
 * The places of the events still on at `nowMs` (every event before the clock is
 * known), most events first, then by name. At a school with a building table,
 * every location a building's code or name appears in counts toward that
 * building, and the rest are "other places". A selected place none of them has
 * stays listed with no events, so it can still be unselected.
 */
export function buildLocationOptions(
  events: readonly Event[],
  nowMs: number | null,
  selected: readonly string[],
  school: string,
): LocationOption[] {
  const resolver = buildingResolver(school);
  const places = new Map<string, { count: number; spellings: Map<string, number>; building: CampusBuilding | null }>();
  for (const event of events) {
    const label = event.location?.replace(/\s+/g, " ").trim();
    if (!label || (nowMs !== null && !hasActiveEventOccurrence(event, nowMs))) continue;
    const building = resolver?.resolve(label) ?? null;
    const key = building ? buildingLocationValue(building.id) : locationKey(label);
    if (!key) continue;
    const place = places.get(key) ?? { count: 0, spellings: new Map<string, number>(), building };
    place.count += 1;
    place.spellings.set(label, (place.spellings.get(label) ?? 0) + 1);
    places.set(key, place);
  }
  const option = (key: string, count: number, building: CampusBuilding | null, label: string): LocationOption => building
    ? { value: key, key, label: buildingLabel(building), count, other: false, searchText: [building.name, ...building.aliases].join(" ").toLocaleLowerCase() }
    : { value: label, key, label, count, other: resolver !== null, searchText: "" };
  const options = [...places].map(([key, { count, spellings, building }]) =>
    // A place's most used spelling; the first one seen on a tie.
    option(key, count, building, [...spellings].reduce((best, spelling) => spelling[1] > best[1] ? spelling : best)[0]));
  options.sort((a, b) => Number(a.other) - Number(b.other) || b.count - a.count || a.label.localeCompare(b.label));
  for (const value of selected) {
    const key = locationChoiceKey(value);
    if (!key || places.has(key)) continue;
    const building = value.startsWith(BUILDING_CHOICE) ? resolver?.buildings.find(item => buildingLocationValue(item.id) === key) ?? null : null;
    if (value.startsWith(BUILDING_CHOICE) && !building) continue;
    options.push(option(key, 0, building, value));
    places.set(key, { count: 0, spellings: new Map(), building });
  }
  return options;
}

/** Whether a place matches what the reader typed into the location search: its name, a building's code or other names. */
export function matchesLocationSearch(option: LocationOption, search: string): boolean {
  const query = search.trim().toLocaleLowerCase();
  if (!query) return true;
  const compactQuery = locationKey(query);
  return option.label.toLocaleLowerCase().includes(query) || option.searchText.includes(query)
    || (compactQuery.length > 0 && locationKey(option.label).includes(compactQuery));
}

/**
 * The places chosen after the reader picks or unpicks `values`. None chosen
 * means every place ("All locations"), so every place shows as picked; unpicking
 * one then keeps all the others, and picking every place by hand is All again.
 * After the reader clears All (`cleared`), none chosen starts from no place
 * picked, so a tap picks just that place.
 */
export function chooseLocations(
  selected: readonly string[],
  values: readonly string[],
  pick: boolean,
  options: readonly LocationOption[],
  cleared = false,
): string[] {
  const keys = new Set(values.map(locationChoiceKey));
  const from = selected.length === 0 && !cleared ? options.map(option => option.value) : selected;
  const next = pick
    ? [...from, ...values.filter(value => !from.some(chosen => locationChoiceKey(chosen) === locationChoiceKey(value)))]
    : from.filter(value => !keys.has(locationChoiceKey(value)));
  const chosen = new Set(next.map(locationChoiceKey));
  return options.every(option => chosen.has(option.key)) ? [] : next;
}

/** How a club's name compares: spellings that differ in capitals, accents or punctuation are one club. */
function clubKey(name: string): string {
  return searchableText(name).letters;
}

/** The clubs an event is by: the one that lists it and the ones that run it with it. */
function eventClubs(event: Event): string[] {
  return [event.club, ...(event.cohosts ?? []).map(club => club.club_name)].filter((name): name is string => Boolean(name));
}

/** One club the club filter offers, and how many events are by it. */
export interface ClubOption {
  /** Its name, which choosing it keeps. */
  value: string;
  key: string;
  count: number;
}

/**
 * The clubs of the events still on at `nowMs` (every event before the clock is
 * known), most events first, then by name. A selected club none of them is by
 * stays listed with no events, so it can still be unselected.
 */
export function buildClubOptions(events: readonly Event[], nowMs: number | null, selected: readonly string[]): ClubOption[] {
  const clubs = new Map<string, ClubOption>();
  for (const event of events) {
    if (nowMs !== null && !hasActiveEventOccurrence(event, nowMs)) continue;
    // Counted once for an event that names a club twice.
    for (const [key, value] of new Map(eventClubs(event).map(name => [clubKey(name), name]))) {
      if (!key) continue;
      const club = clubs.get(key) ?? { value, key, count: 0 };
      club.count += 1;
      clubs.set(key, club);
    }
  }
  const options = [...clubs.values()].sort((a, b) => b.count - a.count || a.value.localeCompare(b.value));
  for (const value of selected) {
    const key = clubKey(value);
    if (key && !clubs.has(key)) options.push({ value, key, count: 0 });
  }
  return options;
}

function normalizeSelectedValues(values: string[]): string[] {
  return values.map((value) => value.trim().toLocaleLowerCase()).filter(Boolean);
}

const RANDOM_EVENT_SEARCH_QUERY = "random";

interface DateFilterRange {
  startMs: number;
  endMs: number;
}

function resolveDateFilterRange(
  dateFilter: EventDateFilter,
  customDate: string,
  customDateEnd: string,
  currentDate: Date,
  timeZone: string,
): DateFilterRange | null {
  if (dateFilter === "any") return null;

  const today = schoolCalendarDate(currentDate, timeZone);
  let start: Date;
  let end: Date;

  switch (dateFilter) {
    case "today":
      start = today;
      end = addCalendarDays(today, 1);
      break;
    case "tomorrow":
      start = addCalendarDays(today, 1);
      end = addCalendarDays(today, 2);
      break;
    case "thisWeek": {
      const daysUntilNextMonday = today.getUTCDay() === 0 ? 1 : 8 - today.getUTCDay();
      start = today;
      end = addCalendarDays(today, daysUntilNextMonday);
      break;
    }
    case "thisWeekend": {
      const day = today.getUTCDay();
      const daysUntilSaturday = day === 0 ? -1 : (6 - day + 7) % 7;
      start = addCalendarDays(today, daysUntilSaturday);
      end = addCalendarDays(start, 2);
      break;
    }
    case "nextWeek": {
      const daysSinceMonday = today.getUTCDay() === 0 ? 6 : today.getUTCDay() - 1;
      start = addCalendarDays(today, 7 - daysSinceMonday);
      end = addCalendarDays(start, 7);
      break;
    }
    case "custom": {
      if (!parseLocalDateValue(customDate) || !parseLocalDateValue(customDateEnd)) return null;
      start = new Date(`${customDate}T00:00:00Z`);
      end = addCalendarDays(new Date(`${customDateEnd}T00:00:00Z`), 1);
      break;
    }
  }

  return {
    startMs: Date.parse(localDateTimeToUtc(start.toISOString().slice(0, 16), timeZone)),
    endMs: Date.parse(localDateTimeToUtc(end.toISOString().slice(0, 16), timeZone)),
  };
}

function occurrenceOverlapsDateRange(occurrence: Event["occurrences"][number], range: DateFilterRange): boolean {
    const startMs = new Date(occurrence.dtstart_utc).getTime();
    if (Number.isNaN(startMs) || startMs >= range.endMs) return false;

    if (!occurrence.dtend_utc) {
      return startMs >= range.startMs;
    }

    const endMs = new Date(occurrence.dtend_utc).getTime();
    return !Number.isNaN(endMs) && endMs > range.startMs;
}

/** Keep the same matching sessions in cards, date sections, and later filters. */
function filterCampusSeasonOccurrences(
  event: Event,
  selected: readonly CampusSeasonFilterOption[],
  timeZone: string,
  isListed: (occurrence: Occurrence) => boolean,
): Event[] {
  const matching = selected.filter(option => event.campus_season_ids?.includes(option.classificationId));
  if (matching.some(option => option.id === option.classificationId)) return [event];
  const ranges = matching.flatMap(option => option.windows.map(window => {
    const end = addCalendarDays(new Date(`${window.end_date}T00:00:00Z`), 1);
    return {
      startMs: Date.parse(localDateTimeToUtc(`${window.start_date}T00:00`, timeZone)),
      endMs: Date.parse(localDateTimeToUtc(end.toISOString().slice(0, 16), timeZone)),
    };
  }));
  const occurrences = event.occurrences.filter(occurrence =>
    isListed(occurrence) && ranges.some(range => occurrenceOverlapsDateRange(occurrence, range)),
  );
  return occurrences.length > 0 ? [{ ...event, occurrences }] : [];
}

const THREE_WEEKS_MS = 21 * 24 * 60 * 60 * 1000;

/** "Recurring" means a series whose occurrences span at least three weeks. */
export function recursAtLeastThreeWeeks(event: Event): boolean {
  let earliest = Number.POSITIVE_INFINITY;
  let latest = Number.NEGATIVE_INFINITY;
  for (const occurrence of event.occurrences) {
    const start = Date.parse(occurrence.dtstart_utc);
    if (Number.isNaN(start)) continue;
    if (start < earliest) earliest = start;
    if (start > latest) latest = start;
  }
  return latest - earliest >= THREE_WEEKS_MS;
}

/**
 * Whether the host choice lists an event. It is obeyed whatever chip is on (the varsity games chip
 * changes the choice itself: `resolveHostScope`), except that an email names every host's events.
 */
export function isInHostChoice(
  event: Event,
  filters: Pick<SearchFilters, "emailedEventIds" | "hostScope" | "nonClubs">,
): boolean {
  return filters.emailedEventIds.length > 0 || isInHostScope(event, filters.hostScope, filters.nonClubs);
}

export function filterEvents(
  events: Event[],
  filters: SearchFilters,
  getSchoolTimezone: (school: Event["school"]) => string,
  goingCounts: Readonly<Record<string, { going_count: number }>> = {},
): Event[] {
  const isRandomSearch = filters.searchQuery.trim().toLowerCase() === RANDOM_EVENT_SEARCH_QUERY;
  const matchesSearch = textSearch(isRandomSearch ? "" : filters.searchQuery);
  const goingSet = filters.goingFilter ? new Set(filters.goingEventIds) : null;
  const emailedSet = filters.emailedEventIds.length > 0 ? new Set(filters.emailedEventIds) : null;
  const recurringIds = filters.recurring
    ? new Set(events.filter(recursAtLeastThreeWeeks).map(event => event.id))
    : null;
  const locationKeys = new Set(filters.selectedLocations.map(locationChoiceKey).filter(Boolean));
  const foods = normalizeSelectedValues(filters.selectedFoods);
  const clubs = new Set(filters.selectedClubs.map(clubKey).filter(Boolean));
  const minPrice = filters.minPrice ? parseFloat(filters.minPrice) : Number.NaN;
  const maxPrice = filters.maxPrice ? parseFloat(filters.maxPrice) : Number.NaN;
  const addedSinceTime = filters.addedSince
    ? Date.parse(filters.addedSince)
    : Number.NaN;
  const currentDate = new Date(Date.now());
  // The start filter: an event is listed while a session is still on at the start
  // (in its school's time), and without a start every event is.
  const startsMs = new Map<string, number | null>();
  const startOf = (event: Event): number | null => {
    const timeZone = getSchoolTimezone(event.school);
    if (!startsMs.has(timeZone)) {
      startsMs.set(timeZone, resolveStartFromMs(filters.startFrom, filters.startNowMs ?? currentDate.getTime(), timeZone));
    }
    return startsMs.get(timeZone) ?? null;
  };
  const listedFrom = (startMs: number | null) => (occurrence: Occurrence) =>
    startMs === null || isActiveOrUpcomingOccurrence(occurrence, startMs);
  const started = events.filter((event) => {
    const startMs = startOf(event);
    return startMs === null || !hasEventEnded(event, startMs);
  });
  const dateRanges = new Map<string, DateFilterRange | null>();
  // Carry only matching, listed sessions into cards and date sections.
  // Returning the original occurrence list could label a Today result Tomorrow.
  const dateCandidates = filters.dateFilter !== "any"
    ? started.map((event) => {
      const timeZone = getSchoolTimezone(event.school);
      if (!dateRanges.has(timeZone)) {
        dateRanges.set(timeZone, resolveDateFilterRange(filters.dateFilter, filters.customDate, filters.customDateEnd, currentDate, timeZone));
      }
      const dateRange = dateRanges.get(timeZone);
      if (!dateRange) return event;
      const isListed = listedFrom(startOf(event));
      return {
        ...event,
        occurrences: event.occurrences.filter((occurrence) =>
          isListed(occurrence) &&
          occurrenceOverlapsDateRange(occurrence, dateRange),
        ),
      };
    }).filter((event) => event.occurrences.length > 0)
    : started;

  const selectedSeasons = filters.campusSeasonOptions.filter(option => filters.campusSeasonIds.includes(option.id));
  const candidates = filters.campusSeasonIds.length > 0
    ? dateCandidates.flatMap(event => filterCampusSeasonOccurrences(event, selectedSeasons, getSchoolTimezone(event.school), listedFrom(startOf(event))))
    : dateCandidates;

  const filtered = candidates.filter((event) => {
    const food = event.food ?? [];
    const price = event.price ?? 0;

    if (!matchesSearch(eventSearchNames(event), [event.description])) {
      return false;
    }

    if (goingSet && !goingSet.has(event.id)) {
      return false;
    }
    if ((goingCounts[event.id]?.going_count ?? 0) < filters.minGoing) return false;

    if (filters.employersOnCampus && event.employers_on_campus !== true) return false;
    if (filters.freeFoodOnCampus && event.free_food_on_campus !== true) return false;
    if (filters.competitions && event.competition !== true) return false;
    if (filters.featured && event.featured !== true) return false;
    if (filters.sportsGame && event.sports_game !== true) return false;
    if (emailedSet && !emailedSet.has(event.id)) return false;
    if (!isInHostChoice(event, filters)) return false;
    if (recurringIds && !recurringIds.has(event.id)) return false;


    if (filters.hasFoodFilter && food.length === 0) {
      return false;
    }

    if (!Number.isNaN(addedSinceTime)) {
      // An event nobody can say was announced since then is not new.
      const announcedTime = Date.parse(event.announced_at ?? "");
      if (Number.isNaN(announcedTime) || announcedTime < addedSinceTime) {
        return false;
      }
    }

    if (filters.selectedDays.length > 0) {
      const weekdays = getEventWeekdays(event, getSchoolTimezone(event.school));
      if (!filters.selectedDays.every((day) => weekdays.has(day))) return false;
    }

    if (price < minPrice || price > maxPrice) return false;

    // Any of the chosen places.
    if (locationKeys.size > 0 && !eventLocationKeys(event).some(key => locationKeys.has(key))) return false;

    if (foods.length > 0) {
      const availableFoods = food.map((item) => item.toLocaleLowerCase());
      if (!foods.every((query) => availableFoods.some((item) => item.includes(query)))) {
        return false;
      }
    }

    if (
      filters.selectedCategories.length > 0 &&
      !filters.selectedCategories.includes(getEventCategory(event))
    ) {
      return false;
    }

    if (filters.registration && !event.registration) {
      return false;
    }

    // Any of the chosen clubs.
    if (clubs.size > 0 && !eventClubs(event).some(club => clubs.has(clubKey(club)))) return false;

    return true;
  });

  if (!isRandomSearch || filtered.length === 0) {
    return filtered;
  }

  const randomEvent = filtered[Math.floor(Math.random() * filtered.length)];
  return randomEvent ? [randomEvent] : [];
}

function eventSortValue(event: Event, sortBy: string, now: Date): string | number {
  switch (sortBy) {
    case "date": {
      const primary = getPrimaryOccurrence(event, now);
      const timestamp = primary?.dtstart_utc
        ? new Date(primary.dtstart_utc).getTime()
        : Number.NaN;
      return Number.isNaN(timestamp) ? 0 : timestamp;
    }
    case "title":
      return event.title;
    case "location":
      return event.location ?? "";
    case "price":
      return event.price || 0;
    case "added_at": {
      const timestamp = new Date(event.added_at).getTime();
      return Number.isNaN(timestamp) ? 0 : timestamp;
    }
    default:
      return 0;
  }
}

/** `events` in the reader's order as of `nowMs`, when an event's date is its next session's. */
export function sortEvents(
  events: Event[],
  { sortBy, sortOrder }: SortOptions,
  nowMs: number,
): Event[] {
  const now = new Date(nowMs);
  const ranked = events.map((event) => ({
    event,
    value: eventSortValue(event, sortBy, now),
  }));
  ranked.sort((a, b) => {
    const comparison = typeof a.value === "string" && typeof b.value === "string"
      ? a.value.localeCompare(b.value)
      : Number(a.value) - Number(b.value);
    return sortOrder === "asc" ? comparison : -comparison;
  });
  return ranked.map(({ event }) => event);
}

function getEventWeekdays(event: Event, timeZone: string): Set<string> {
  return new Set((event.occurrences ?? []).flatMap((occurrence) => {
    const date = new Date(occurrence.dtstart_utc);
    return Number.isNaN(date.getTime()) ? [] : [
      date.toLocaleDateString("en-US", { weekday: "long", timeZone }),
    ];
  }));
}
