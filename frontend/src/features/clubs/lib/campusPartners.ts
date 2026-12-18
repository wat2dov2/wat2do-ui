import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "@/features/search/api/filterService";
import { filterEvents, sortEvents } from "@/features/search/api/searchService";
import { campusPartnerPath, campusPartnerReportPath } from "@/shared/constants/routes";
import { getSchoolOrigin } from "@/shared/constants/schools";
import type { Club, Event } from "@/shared/types";

/**
 * A campus partner's co-branded page, on its school's site, as the link the
 * partner shares with every club.
 */
export function campusPartnerPageUrl(partner: { school: string; slug: string }): string {
  return `${getSchoolOrigin(partner.school)}${campusPartnerPath(partner.slug)}`;
}

/** The link that opens a partner's monthly report. */
export function campusPartnerReportUrl(partner: { school: string }, reportToken: string): string {
  return `${getSchoolOrigin(partner.school)}${campusPartnerReportPath(reportToken)}`;
}

/** Which of the school's clubs a partner's page lists: the ones still to claim, or those already run. */
export type PartnerClubTab = "unclaimed" | "claimed";

/** The school's clubs on one tab of a partner's page, matching `search`, by name. */
export function partnerPageClubs(clubs: readonly Club[], tab: PartnerClubTab, search: string): Club[] {
  const query = search.trim().toLocaleLowerCase();
  return clubs
    .filter((club) => Boolean(club.verified) === (tab === "claimed"))
    .filter((club) => !query || club.club_name.toLocaleLowerCase().includes(query) || club.ig?.toLocaleLowerCase().includes(query))
    .sort((a, b) => a.club_name.localeCompare(b.club_name));
}

const DEFAULT_QUERY = filterStateToStoreValues(EMPTY_FILTER_STATE);

/**
 * What is on this week, soonest first: the events page's own "This week" filter
 * (today to the end of Sunday, on the school's clock).
 */
export function eventsThisWeek(
  events: Event[],
  getSchoolTimezone: (school: Event["school"]) => string,
  nowMs: number,
): Event[] {
  return sortEvents(
    filterEvents(
      events,
      { ...DEFAULT_QUERY, dateFilter: "thisWeek", goingEventIds: [], campusSeasonOptions: [], campusClubIds: null, startNowMs: nowMs },
      getSchoolTimezone,
    ),
    DEFAULT_QUERY,
  );
}

/** The month before or after a `YYYY-MM` month, `by` months away. */
export function shiftMonth(month: string, by: number): string {
  const [year, monthNumber] = month.split("-").map(Number);
  const shifted = new Date(Date.UTC(year, monthNumber - 1 + by, 1));
  return shifted.toISOString().slice(0, 7);
}

/** A `YYYY-MM` month as the reader's language names it ("December 2026"). */
export function formatMonth(month: string, locale: string): string {
  const [year, monthNumber] = month.split("-").map(Number);
  return new Date(Date.UTC(year, monthNumber - 1, 1)).toLocaleDateString(locale, {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  });
}

/** How a month's number compares with the month before. */
export type MonthChange =
  | { kind: "up" | "down"; delta: number; percent: number | null }
  | { kind: "same" };

export function monthChange(current: number, previous: number): MonthChange {
  if (current === previous) return { kind: "same" };
  const delta = Math.abs(current - previous);
  // A rise from nothing has no meaningful percentage.
  const percent = previous === 0 ? null : Math.round((delta / previous) * 100);
  return { kind: current > previous ? "up" : "down", delta, percent };
}
