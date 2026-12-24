import type { DateSectionGroup } from "@/features/events/lib/eventDateSections";
import { isCampusEvent, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { controlBox } from "@/shared/config/controlBox";
import type { Event } from "@/shared/types";
import { getPrimaryOccurrence, schoolCalendarDate } from "@/shared/utils/date";

/** One day's campus events past the first few: the row that stands for them until the reader opens it. */
export interface CampusDayFold {
  /** The day, once per list. */
  key: string;
  /** The first event it folds, whose date is the day's. */
  first: Event;
  count: number;
}

/** A date section with its days' extra campus events folded away, except on the days in `openDays`. */
export interface FoldedDateSectionGroup extends DateSectionGroup {
  folds: CampusDayFold[];
}

/** The day `event` counts toward: its section's when that is a single day, else the school's day it starts. */
function eventDayKey(event: Event, group: DateSectionGroup, timeZone: string, now: Date): string {
  const start = group.section.kind === "range" ? getPrimaryOccurrence(event, now)?.dtstart_utc : null;
  return start ? `${group.key}:${schoolCalendarDate(new Date(start), timeZone).getTime()}` : group.key;
}

/**
 * Clubs lead the events list, so it shows at most `campusEventsPerDay` of a
 * day's campus events (`isCampusEvent`), the soonest, and folds the rest under
 * one row for that day (Tony, 2026-12-23). Club events, student union events
 * and events that already ended never fold, and a day whose row is open
 * (`openDays`) shows them all in their time order. Without `nonClubs`, nothing
 * folds.
 */
export function foldCampusEvents(
  groups: readonly DateSectionGroup[],
  nonClubs: NonClubHosts | null,
  openDays: ReadonlySet<string>,
  getSchoolTimezone: (school: Event["school"]) => string,
  now: Date = new Date(),
): FoldedDateSectionGroup[] {
  return groups.map((group) => {
    if (nonClubs === null || group.section.kind === "past") return { ...group, folds: [] };
    const shownPerDay = new Map<string, number>();
    const folds = new Map<string, CampusDayFold>();
    const events = group.events.filter((event) => {
      if (!isCampusEvent(event, nonClubs)) return true;
      const key = eventDayKey(event, group, getSchoolTimezone(event.school), now);
      const shown = shownPerDay.get(key) ?? 0;
      if (shown < controlBox.eventDiscovery.campusEventsPerDay) {
        shownPerDay.set(key, shown + 1);
        return true;
      }
      const fold = folds.get(key);
      if (fold) fold.count += 1;
      else folds.set(key, { key, first: event, count: 1 });
      return openDays.has(key);
    });
    return { ...group, events, folds: [...folds.values()] };
  });
}
