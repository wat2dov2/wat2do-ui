import { expect, test } from "@playwright/test";
import termStarts from "../../backend/controlbox/term_starts.json" with { type: "json" };
import { upcomingTermStart } from "../src/features/events/lib/termStartBanner";
import { formatCalendarDay } from "../src/shared/utils/date";

const at = (iso: string) => Date.parse(iso);
const uwaterloo = { slug: "uwaterloo", timezone: "America/Toronto" };
const { first_day: firstDay } = termStarts.schools.uwaterloo;
const daysBefore = (days: number) => new Date(at(`${firstDay}T17:00:00Z`) - days * 86_400_000).getTime();

test("a school counts down to its own first day of classes, through that day on its own clock", () => {
  expect(upcomingTermStart(uwaterloo, daysBefore(1))).toEqual({ term: "winter", firstDay });
  expect(upcomingTermStart(uwaterloo, daysBefore(0))).toEqual({ term: "winter", firstDay });
  expect(upcomingTermStart(uwaterloo, daysBefore(-1))).toBeNull();
  expect(upcomingTermStart(uwaterloo, daysBefore(termStarts.days_before))).not.toBeNull();
  expect(upcomingTermStart(uwaterloo, daysBefore(termStarts.days_before + 1))).toBeNull();
  // 9 PM on the first day in Los Angeles is already the next day in UTC: still on.
  const berkeley = { slug: "berkeley", timezone: "America/Los_Angeles" };
  const next = new Date(at(`${termStarts.schools.berkeley.first_day}T05:00:00Z`) + 86_400_000).getTime();
  expect(upcomingTermStart(berkeley, next)?.term).toBe("spring");
});

test("a school without a verified date shows none", () => {
  expect(upcomingTermStart({ slug: "nowhere", timezone: "America/Toronto" }, daysBefore(1))).toBeNull();
});

test("the banner's day names the weekday and leaves the year out", () => {
  expect(formatCalendarDay("2027-01-11", "en", { year: undefined })).toBe("Monday, January 11");
  expect(formatCalendarDay("2027-01-11", "fr", { year: undefined })).toBe("lundi 11 janvier");
});
