import termStarts from "../../../../../backend/controlbox/term_starts.json" with { type: "json" };
import type { SchoolSummary } from "@/shared/api/schools.api";
import { addCalendarDays, schoolCalendarDate } from "@/shared/utils/date";

export interface TermStart {
  /** What the school's students call the term. */
  term: "winter" | "spring";
  /** The first day of classes, as "2027-01-11". */
  firstDay: string;
}

const TERM_STARTS = termStarts.schools as Record<string, { term: TermStart["term"]; first_day: string } | undefined>;

/**
 * The next term at `school`, from a few weeks before its first day of classes
 * through that day on the school's own clock (Tony, 2026-12-30: "ship a banner
 * for each schools respective start date"), or null outside that time and at a
 * school whose date is not verified (backend/controlbox/term_starts.json).
 */
export function upcomingTermStart(
  school: Pick<SchoolSummary, "slug" | "timezone">,
  now = Date.now(),
): TermStart | null {
  const start = TERM_STARTS[school.slug];
  if (!start) return null;
  const today = schoolCalendarDate(now, school.timezone);
  const day = (date: Date) => date.toISOString().slice(0, 10);
  if (start.first_day < day(today) || start.first_day > day(addCalendarDays(today, termStarts.days_before))) return null;
  return { term: start.term, firstDay: start.first_day };
}
