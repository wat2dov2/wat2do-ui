import { expect, test } from "@playwright/test";
import { formatStartsIn, minutesUntilStartToday } from "../src/shared/utils/date";

const TORONTO = "America/Toronto";
// Monday, Dec 7 2026, 1:10 PM in Toronto (EST, UTC-5).
const NOW_MS = Date.parse("2026-12-07T18:10:00Z");

const event = (...sessions: Array<[string, string | null]>) => ({
  occurrences: sessions.map(([start, end]) => ({ dtstart_utc: start, dtend_utc: end })),
});

test("an event later today counts down to its start on the school's clock", () => {
  // 11:30 PM tonight in Toronto is already Dec 8 in UTC.
  expect(minutesUntilStartToday(event(["2026-12-08T04:30:00Z", null]), TORONTO, NOW_MS)).toBe(10 * 60 + 20);
  // 3:00 PM today.
  expect(minutesUntilStartToday(event(["2026-12-07T20:00:00Z", "2026-12-07T22:00:00Z"]), TORONTO, NOW_MS)).toBe(110);
});

test("a start seconds away still reads one minute", () => {
  expect(minutesUntilStartToday(event(["2026-12-07T18:10:45Z", null]), TORONTO, NOW_MS)).toBe(1);
});

test("no countdown once an event has started, or for a start on a later day", () => {
  // Started at 1:00 PM, on until 3:00 PM: the card shows Live instead.
  expect(minutesUntilStartToday(event(["2026-12-07T18:00:00Z", "2026-12-07T20:00:00Z"]), TORONTO, NOW_MS)).toBeNull();
  // No end time, started 30 minutes ago: still within the visibility window, so live.
  expect(minutesUntilStartToday(event(["2026-12-07T17:40:00Z", null]), TORONTO, NOW_MS)).toBeNull();
  // 12:30 AM tomorrow in Toronto.
  expect(minutesUntilStartToday(event(["2026-12-08T05:30:00Z", null]), TORONTO, NOW_MS)).toBeNull();
  // Ended this morning.
  expect(minutesUntilStartToday(event(["2026-12-07T14:00:00Z", "2026-12-07T15:00:00Z"]), TORONTO, NOW_MS)).toBeNull();
});

test("a series counts down to its next session today, not one that already ended", () => {
  const series = event(
    ["2026-12-07T14:00:00Z", "2026-12-07T15:00:00Z"],
    ["2026-12-07T23:00:00Z", "2026-12-08T01:00:00Z"],
    ["2026-12-14T23:00:00Z", "2026-12-15T01:00:00Z"],
  );
  expect(minutesUntilStartToday(series, TORONTO, NOW_MS)).toBe(4 * 60 + 50);
});

test("today is the school's day, not the reader's or UTC's", () => {
  // 11:30 PM tonight in Los Angeles is 2:30 AM tomorrow in Toronto. (Not Vancouver:
  // newer tz data keeps British Columbia on UTC-7 all year from November 2026.)
  const lateInLosAngeles = event(["2026-12-08T07:30:00Z", null]);
  expect(minutesUntilStartToday(lateInLosAngeles, "America/Los_Angeles", NOW_MS)).toBe(13 * 60 + 20);
  expect(minutesUntilStartToday(lateInLosAngeles, TORONTO, NOW_MS)).toBeNull();
});

test("the badge's time is compact: minutes under an hour, else whole hours rounded down", () => {
  expect(formatStartsIn(45, "en")).toBe("45 min");
  expect(formatStartsIn(0.2, "en")).toBe("1 min");
  expect(formatStartsIn(59, "en")).toBe("59 min");
  expect(formatStartsIn(60, "en")).toBe("1h");
  expect(formatStartsIn(135, "en")).toBe("2h");
  expect(formatStartsIn(179, "en")).toBe("2h");
  expect(formatStartsIn(620, "en")).toBe("10h");
  // French joins number and unit with a no-break space (which one depends on the ICU version).
  expect(formatStartsIn(45, "fr").replace(/\s/gu, " ")).toBe("45 min");
  expect(formatStartsIn(135, "ru")).toBe("2 ч");
});
