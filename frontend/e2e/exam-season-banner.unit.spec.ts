import { expect, test } from "@playwright/test";
import { showsExamSeasonBanner } from "../src/features/events/lib/examSeasonBanner";
import type { SchoolSummary } from "../src/shared/api/schools.api";

type Season = NonNullable<SchoolSummary["event_seasons"]>[number];

const season = (classificationId: string, windows: Array<[string, string]>, id = classificationId): Season => ({
  id,
  classification_id: classificationId,
  labels: { en: classificationId },
  display_windows: windows.map(([start_date, end_date]) => ({ start_date, end_date })),
});

// McGill's Fall 2026 windows: midterm de-stress, then finals from two weeks before the first exam.
const mcgillSeasons = [
  season("exam_destress", [["2026-09-21", "2026-11-08"], ["2026-11-23", "2026-12-22"]]),
  season("finals_prep", [["2026-11-23", "2026-12-22"]]),
];
const school = (timezone: string, event_seasons: Season[] = mcgillSeasons) => ({ timezone, event_seasons });
const at = (iso: string) => Date.parse(iso);

test("a Canadian school shows the banner through its finals window, both ends included", () => {
  const mcgill = school("America/Toronto");
  expect(showsExamSeasonBanner(mcgill, at("2026-12-12T17:00:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mcgill, at("2026-11-23T12:00:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mcgill, at("2026-12-22T12:00:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mcgill, at("2026-11-22T12:00:00Z"))).toBe(false);
  expect(showsExamSeasonBanner(mcgill, at("2026-12-23T12:00:00Z"))).toBe(false);
});

test("an American school shows it through its own finals window too", () => {
  // Berkeley (Los Angeles, UTC-08:00): Fall 2026 finals window Nov 30 to Dec 18.
  const berkeley = school("America/Los_Angeles", [season("finals_prep", [["2026-11-30", "2026-12-18"]])]);
  expect(showsExamSeasonBanner(berkeley, at("2026-12-15T20:00:00Z"))).toBe(true);
  // 11 PM on Dec 18 in Berkeley is already Dec 19 in UTC: still on.
  expect(showsExamSeasonBanner(berkeley, at("2026-12-19T07:00:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(berkeley, at("2026-12-19T08:00:00Z"))).toBe(false);
  expect(showsExamSeasonBanner(berkeley, at("2026-11-29T20:00:00Z"))).toBe(false);
  // Columbia (New York): Dec 3 to Dec 23.
  const columbia = school("America/New_York", [season("finals_prep", [["2026-12-03", "2026-12-23"]])]);
  expect(showsExamSeasonBanner(columbia, at("2026-12-23T12:00:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(columbia, at("2026-12-24T12:00:00Z"))).toBe(false);
});

test("only the finals window counts: midterm de-stress weeks and a school with no verified finals window show nothing", () => {
  const midterms = at("2026-10-15T16:00:00Z");
  expect(showsExamSeasonBanner(school("America/Toronto"), midterms)).toBe(false);
  // UdeM has de-stress weeks for midterms but no verified finals window.
  const udem = school("America/Toronto", [season("exam_destress", [["2026-09-22", "2026-11-09"]]), season("finals_prep", [])]);
  expect(showsExamSeasonBanner(udem, at("2026-12-12T17:00:00Z"))).toBe(false);
  expect(showsExamSeasonBanner(udem, at("2026-10-15T16:00:00Z"))).toBe(false);
  // A school summary without its seasons (another school's, in the directory).
  expect(showsExamSeasonBanner({ timezone: "America/Toronto" }, at("2026-12-12T17:00:00Z"))).toBe(false);
  expect(showsExamSeasonBanner(school("America/Toronto", []), at("2026-12-12T17:00:00Z"))).toBe(false);
});

test("a finals window under a filter name of its own still counts by its season", () => {
  const named = school("America/Toronto", [season("finals_prep", [["2026-11-23", "2026-12-22"]], "fall_finals")]);
  expect(showsExamSeasonBanner(named, at("2026-12-12T17:00:00Z"))).toBe(true);
});

test("the day is the school's own: the banner turns on and off at its local midnight", () => {
  const mcgill = school("America/Toronto");
  // 11:30 PM on Dec 22 in Toronto is already Dec 23 in UTC.
  expect(showsExamSeasonBanner(mcgill, at("2026-12-23T04:30:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mcgill, at("2026-12-23T05:00:00Z"))).toBe(false);
  // 7 PM on Nov 22 in Toronto is already Nov 23 in UTC, a day too early.
  expect(showsExamSeasonBanner(mcgill, at("2026-11-23T00:00:00Z"))).toBe(false);

  // Memorial (St. John's, UTC-03:30): Nov 26 to Dec 18.
  const mun = school("America/St_Johns", [season("finals_prep", [["2026-11-26", "2026-12-18"]])]);
  expect(showsExamSeasonBanner(mun, at("2026-11-26T03:29:00Z"))).toBe(false);
  expect(showsExamSeasonBanner(mun, at("2026-11-26T03:30:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mun, at("2026-12-19T03:29:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(mun, at("2026-12-19T03:30:00Z"))).toBe(false);

  // Dalhousie (Halifax, UTC-04:00): Nov 27 to Dec 20.
  const dalhousie = school("America/Halifax", [season("finals_prep", [["2026-11-27", "2026-12-20"]])]);
  expect(showsExamSeasonBanner(dalhousie, at("2026-12-21T03:59:00Z"))).toBe(true);
  expect(showsExamSeasonBanner(dalhousie, at("2026-12-21T04:00:00Z"))).toBe(false);
});
