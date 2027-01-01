import siteBannerControl from "../../../backend/controlbox/site_banner.json" with { type: "json" };
import { schoolCalendarDate } from "@/shared/utils/date";

/**
 * Whether the site wishes a happy new year at `now` (the present unless a test
 * names another moment): the first days of every January on the school's own
 * clock, Toronto's where no school is chosen (Tony, 2027-01-01: "just happy new years").
 */
export function showsNewYearBanner(timeZone = "America/Toronto", now = Date.now()): boolean {
  const today = schoolCalendarDate(now, timeZone);
  return today.getUTCMonth() === 0 && today.getUTCDate() <= siteBannerControl.new_year_days;
}
