import type { SchoolSummary } from "@/shared/api/schools.api";
import { schoolCalendarDate } from "@/shared/utils/date";

/**
 * Every time zone the tz database places in Canada: zone.tab's "CA" rows and
 * the older names that link to them (America/Montreal, Canada/Eastern and the
 * rest). Schools keep no country, but a school's zone is its campus's own
 * (docs/new-school-playbook.md), so the zone tells a Canadian school from an
 * American one on the same clock (America/Toronto against America/New_York).
 */
const CANADIAN_TIME_ZONES = new Set([
  "America/Atikokan",
  "America/Blanc-Sablon",
  "America/Cambridge_Bay",
  "America/Coral_Harbour",
  "America/Creston",
  "America/Dawson",
  "America/Dawson_Creek",
  "America/Edmonton",
  "America/Fort_Nelson",
  "America/Glace_Bay",
  "America/Goose_Bay",
  "America/Halifax",
  "America/Inuvik",
  "America/Iqaluit",
  "America/Moncton",
  "America/Montreal",
  "America/Nipigon",
  "America/Pangnirtung",
  "America/Rainy_River",
  "America/Rankin_Inlet",
  "America/Regina",
  "America/Resolute",
  "America/St_Johns",
  "America/Swift_Current",
  "America/Thunder_Bay",
  "America/Toronto",
  "America/Vancouver",
  "America/Whitehorse",
  "America/Winnipeg",
  "America/Yellowknife",
  "Canada/Atlantic",
  "Canada/Central",
  "Canada/Eastern",
  "Canada/Mountain",
  "Canada/Newfoundland",
  "Canada/Pacific",
  "Canada/Saskatchewan",
  "Canada/Yukon",
]);

/**
 * The campus season whose display windows span a school's final exams, from
 * the study weeks before them to the last exam
 * (backend/controlbox/event_discovery.json, campus_seasons).
 */
const FINALS_SEASON = "finals_prep";

/** The campus season the exam banner's call to action filters the events page to. */
export const EXAM_DESTRESS_SEASON = "exam_destress";

export function isCanadianSchool(school: Pick<SchoolSummary, "timezone">): boolean {
  return CANADIAN_TIME_ZONES.has(school.timezone);
}

/**
 * Whether `school`'s site wishes its students luck on their exams at `now`
 * (the present unless a test names another moment):
 * a Canadian school, on a day of its own clock inside one of its final-exam
 * windows. The windows are set for each term, so the banner comes back every
 * exam season without a change here, and a school with no verified window
 * shows none.
 */
export function showsExamSeasonBanner(
  school: Pick<SchoolSummary, "timezone" | "event_seasons">,
  now = Date.now(),
): boolean {
  if (!isCanadianSchool(school)) return false;
  const today = schoolCalendarDate(now, school.timezone).toISOString().slice(0, 10);
  return (school.event_seasons ?? []).some(
    (season) =>
      season.classification_id === FINALS_SEASON &&
      season.display_windows.some((window) => window.start_date <= today && today <= window.end_date),
  );
}
