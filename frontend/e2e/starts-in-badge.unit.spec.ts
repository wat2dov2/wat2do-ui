import { expect, test } from "@playwright/test";
import { controlBox } from "../src/shared/config/controlBox";
import { formatStartsIn, minutesUntilSoonStart } from "../src/shared/utils/date";

// Monday, Dec 7 2026, 1:10 PM in Toronto.
const NOW_MS = Date.parse("2026-12-07T18:10:00Z");
const MINUTE_MS = 60_000;
const at = (minutesFromNow: number) => new Date(NOW_MS + minutesFromNow * MINUTE_MS).toISOString();

const event = (...sessions: Array<[string, string | null]>) => ({
  occurrences: sessions.map(([start, end]) => ({ dtstart_utc: start, dtend_utc: end })),
});

test("the countdown window is the control box's 24 hours", () => {
  expect(controlBox.eventDiscovery.startsInWindowMs).toBe(24 * 60 * MINUTE_MS);
});

test("a start within the next 24 hours counts down, whatever day it falls on", () => {
  expect(minutesUntilSoonStart(event([at(110), at(230)]), NOW_MS)).toBe(110);
  // 11:30 PM tonight in Toronto, already Dec 8 in UTC.
  expect(minutesUntilSoonStart(event(["2026-12-08T04:30:00Z", null]), NOW_MS)).toBe(10 * 60 + 20);
  // Past midnight: 12:30 AM tomorrow, and 1:00 PM tomorrow.
  expect(minutesUntilSoonStart(event(["2026-12-08T05:30:00Z", null]), NOW_MS)).toBe(11 * 60 + 20);
  expect(minutesUntilSoonStart(event(["2026-12-08T18:00:00Z", null]), NOW_MS)).toBe(23 * 60 + 50);
});

test("23h59m away shows, exactly 24h shows, 24h01m away does not", () => {
  expect(minutesUntilSoonStart(event([at(23 * 60 + 59), null]), NOW_MS)).toBe(23 * 60 + 59);
  expect(minutesUntilSoonStart(event([at(24 * 60), null]), NOW_MS)).toBe(24 * 60);
  expect(minutesUntilSoonStart(event([at(24 * 60 + 1), null]), NOW_MS)).toBeNull();
  expect(minutesUntilSoonStart(event(["2026-12-09T05:30:00Z", null]), NOW_MS)).toBeNull();
});

test("a start seconds away still reads one minute", () => {
  expect(minutesUntilSoonStart(event([at(0.75), null]), NOW_MS)).toBe(1);
});

test("no countdown once an event has started or ended", () => {
  // On now until 3:00 PM: the card shows Live instead.
  expect(minutesUntilSoonStart(event([at(-10), at(110)]), NOW_MS)).toBeNull();
  // No end time, started 30 minutes ago: still within the visibility window, so live.
  expect(minutesUntilSoonStart(event([at(-30), null]), NOW_MS)).toBeNull();
  // An event that ran past midnight and is still on when the next day starts.
  expect(minutesUntilSoonStart(event(["2026-12-07T03:00:00Z", "2026-12-07T19:00:00Z"]), NOW_MS)).toBeNull();
  // Ended this morning.
  expect(minutesUntilSoonStart(event([at(-250), at(-190)]), NOW_MS)).toBeNull();
});

test("a series counts down to its next session, not one that already ended", () => {
  const series = event([at(-250), at(-190)], [at(290), at(410)], [at(7 * 24 * 60), null]);
  expect(minutesUntilSoonStart(series, NOW_MS)).toBe(290);
  const nextWeekOnly = event([at(-250), at(-190)], [at(7 * 24 * 60), null]);
  expect(minutesUntilSoonStart(nextWeekOnly, NOW_MS)).toBeNull();
});

test("the badge's time is compact: minutes under an hour, else whole hours rounded down", () => {
  expect(formatStartsIn(45, "en")).toBe("45 min");
  expect(formatStartsIn(0.2, "en")).toBe("1 min");
  expect(formatStartsIn(59, "en")).toBe("59 min");
  expect(formatStartsIn(60, "en")).toBe("1h");
  expect(formatStartsIn(135, "en")).toBe("2h");
  expect(formatStartsIn(179, "en")).toBe("2h");
  expect(formatStartsIn(620, "en")).toBe("10h");
  expect(formatStartsIn(23 * 60 + 59, "en")).toBe("23h");
  // French joins number and unit with a no-break space (which one depends on the ICU version).
  expect(formatStartsIn(45, "fr").replace(/\s/gu, " ")).toBe("45 min");
  expect(formatStartsIn(135, "ru")).toBe("2 ч");
});
