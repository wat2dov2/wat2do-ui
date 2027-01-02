import { expect, test } from "@playwright/test";
import { controlBox } from "../src/shared/config/controlBox";
import { formatStartsIn, minutesUntilSoonStart } from "../src/shared/utils/date";

// Monday, Dec 7 2026, 1:10 PM in Toronto.
const NOW_MS = Date.parse("2026-12-07T18:10:00Z");
const MINUTE_MS = 60_000;
const TORONTO = "America/Toronto";
const at = (minutesFromNow: number) => new Date(NOW_MS + minutesFromNow * MINUTE_MS).toISOString();

const event = (...sessions: Array<[string, string | null]>) => ({
  occurrences: sessions.map(([start, end]) => ({ dtstart_utc: start, dtend_utc: end })),
});

test("the countdown window is the control box's 6 hours", () => {
  expect(controlBox.eventDiscovery.startsInWindowMs).toBe(6 * 60 * MINUTE_MS);
});

test("a start within the next 6 hours counts down, across midnight too", () => {
  expect(minutesUntilSoonStart(event([at(110), at(230)]), TORONTO, NOW_MS)).toBe(110);
  // 11:30 PM Toronto, 2 hours before a 1:30 AM start the next day.
  const lateNight = Date.parse("2026-12-08T04:30:00Z");
  expect(minutesUntilSoonStart(event(["2026-12-08T06:30:00Z", null]), TORONTO, lateNight)).toBe(120);
  // Tonight's 11:30 PM start is over 6 hours away at 1:10 PM.
  expect(minutesUntilSoonStart(event(["2026-12-08T04:30:00Z", null]), TORONTO, NOW_MS)).toBeNull();
});

test("5h59m away shows, exactly 6h shows, 6h01m away does not", () => {
  expect(minutesUntilSoonStart(event([at(5 * 60 + 59), null]), TORONTO, NOW_MS)).toBe(5 * 60 + 59);
  expect(minutesUntilSoonStart(event([at(6 * 60), null]), TORONTO, NOW_MS)).toBe(6 * 60);
  expect(minutesUntilSoonStart(event([at(6 * 60 + 1), null]), TORONTO, NOW_MS)).toBeNull();
  expect(minutesUntilSoonStart(event([at(23 * 60), null]), TORONTO, NOW_MS)).toBeNull();
});

test("a start seconds away still reads one minute", () => {
  expect(minutesUntilSoonStart(event([at(0.75), null]), TORONTO, NOW_MS)).toBe(1);
});

test("no countdown once an event has started or ended", () => {
  // On now until 3:00 PM: the card shows Live instead.
  expect(minutesUntilSoonStart(event([at(-10), at(110)]), TORONTO, NOW_MS)).toBeNull();
  // No end time, started 30 minutes ago: still within the visibility window, so live.
  expect(minutesUntilSoonStart(event([at(-30), null]), TORONTO, NOW_MS)).toBeNull();
  // An event that ran past midnight and is still on when the next day starts.
  expect(minutesUntilSoonStart(event(["2026-12-07T03:00:00Z", "2026-12-07T19:00:00Z"]), TORONTO, NOW_MS)).toBeNull();
  // Ended this morning.
  expect(minutesUntilSoonStart(event([at(-250), at(-190)]), TORONTO, NOW_MS)).toBeNull();
});

test("a day without an hour has no start to count down to", () => {
  const evening = Date.parse("2026-12-08T02:00:00Z");
  const midnight = "2026-12-08T05:00:00Z";
  expect(minutesUntilSoonStart(event([midnight, null]), TORONTO, evening)).toBeNull();
  // A party from midnight to 3 AM says its hours.
  expect(minutesUntilSoonStart(event([midnight, "2026-12-08T08:00:00Z"]), TORONTO, evening)).toBe(180);
});

test("a series counts down to its next session, not one that already ended", () => {
  const series = event([at(-250), at(-190)], [at(290), at(410)], [at(7 * 24 * 60), null]);
  expect(minutesUntilSoonStart(series, TORONTO, NOW_MS)).toBe(290);
  const nextWeekOnly = event([at(-250), at(-190)], [at(7 * 24 * 60), null]);
  expect(minutesUntilSoonStart(nextWeekOnly, TORONTO, NOW_MS)).toBeNull();
});

test("the badge's time is compact: minutes under an hour, else whole hours rounded down", () => {
  expect(formatStartsIn(45, "en")).toBe("45 min");
  expect(formatStartsIn(0.2, "en")).toBe("1 min");
  expect(formatStartsIn(59, "en")).toBe("59 min");
  expect(formatStartsIn(60, "en")).toBe("1h");
  expect(formatStartsIn(135, "en")).toBe("2h");
  expect(formatStartsIn(179, "en")).toBe("2h");
  expect(formatStartsIn(5 * 60 + 59, "en")).toBe("5h");
  // French joins number and unit with a no-break space (which one depends on the ICU version).
  expect(formatStartsIn(45, "fr").replace(/\s/gu, " ")).toBe("45 min");
  expect(formatStartsIn(135, "ru")).toBe("2 ч");
});
