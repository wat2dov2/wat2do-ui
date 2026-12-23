import type { SchoolSummary } from "@/shared/api/schools.api";
import { schoolCalendarDate } from "@/shared/utils/date";

/**
 * The campus season whose display windows hold the week up to a school's
 * first final exam (backend/controlbox/event_discovery.json, campus_seasons;
 * Tony, 2026-12-23: "destress period is only like a week or so max").
 */
const FINALS_SEASON = "finals_prep";

/** The campus season the exam banner's call to action filters the events page to. */
export const EXAM_DESTRESS_SEASON = "exam_destress";

/**
 * Whether `school`'s site wishes its students luck on their exams at `now`
 * (the present unless a test names another moment): any school, Canadian or
 * American (Tony, 2026-12-15: "we should be showing the top banner like good
 * luck on exams for them date appropriately"), on a day of its own clock inside
 * one of those windows. The windows are set for each term, so the
 * banner comes back every exam season without a change here, and a school with
 * no verified window shows none.
 */
export function showsExamSeasonBanner(
  school: Pick<SchoolSummary, "timezone" | "event_seasons">,
  now = Date.now(),
): boolean {
  const today = schoolCalendarDate(now, school.timezone).toISOString().slice(0, 10);
  return (school.event_seasons ?? []).some(
    (season) =>
      season.classification_id === FINALS_SEASON &&
      season.display_windows.some((window) => window.start_date <= today && today <= window.end_date),
  );
}
