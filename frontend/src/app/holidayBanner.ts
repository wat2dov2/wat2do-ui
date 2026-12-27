import siteBannerControl from "../../../backend/controlbox/site_banner.json" with { type: "json" };
import { schoolCalendarDate } from "@/shared/utils/date";

const { first_day: firstDay, last_day: lastDay } = siteBannerControl.holidays;

/**
 * Whether the site wishes everyone happy holidays at `now` (the present unless
 * a test names another moment): from `first_day` in December through
 * `last_day` in January on the school's own clock, Toronto's where no school
 * is chosen (Tony, 2026-12-27: "until like jan 1st"). It comes back every year.
 */
export function showsHolidayBanner(timeZone = "America/Toronto", now = Date.now()): boolean {
  const day = schoolCalendarDate(now, timeZone).toISOString().slice(5, 10);
  return day >= firstDay || day <= lastDay;
}
