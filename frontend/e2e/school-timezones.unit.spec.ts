import { DEFAULT_APP_CONSTANTS } from "../src/shared/api/metaApi";
import { getClubCategoryConfig } from "../src/shared/data/clubCategoryStyles";
import { test, expect } from "@playwright/test";
import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { daysWithoutHour, formatCalendarDay, formatCardDate, formatCardTime, formatCardWhen, formatCountdown, formatDayOfMonth, formatEventDateSectionRange, formatOccurrence, formatTimeUntil, getEventDateSection, getPrimaryOccurrence, hasActiveEventOccurrence, isEventHappeningNow, localDateTimeToUtc, toLocalDateTimeInput } from "../src/shared/utils/date";
import { eventToFormData } from "../src/shared/utils/event";
import { buildEventUpdatePayload } from "../src/shared/api/eventPayload";
import { formatPositionDeadlineBadge } from "../src/features/positions/lib/positionDates";
import type { Event, Position } from "../src/shared/types";
import { buildGoogleCalendarUrl, generateICS } from "../src/shared/utils/generateICS";
import { filterEvents } from "../src/features/search/api/searchService";
import { EMPTY_FILTER_STATE } from "../src/features/search/api/filterService";
import { formatRelativeTime, formatRelativeTimeCompact } from "../src/shared/utils/relativeTime";
import { promotedOccurrence } from "../src/features/admin/lib/instagramCarousel";

test("future and invalid catalog arrivals never display just now", () => {
  const originalNow = Date.now;
  Date.now = () => Date.parse("2026-10-02T03:18:00Z");
  try {
    const future = "2026-10-02T04:07:19Z";
    expect(formatRelativeTime(future, undefined, { timeZone: "America/Toronto", locale: "en-US" })).toContain("12:07");
    expect(formatRelativeTimeCompact(future)).not.toBe("just now");
    expect(formatRelativeTime("invalid")).toBe("");
    expect(formatRelativeTimeCompact("invalid")).toBe("");
    expect(formatRelativeTime("2026-10-02T03:08:00Z")).toBe("10 minutes ago");
  } finally {
    Date.now = originalNow;
  }
});

test("a wait is rounded up, so nobody comes back too early", () => {
  const until = (seconds: number, locale = "en") => formatTimeUntil(seconds, locale).replaceAll(/[\u202f\u00a0]/g, " ");
  expect([1, 60, 61, 59 * 60, 59 * 60 + 1, 3600, 3601, 5 * 3600].map(seconds => until(seconds))).toEqual([
    "in 1 minute", "in 1 minute", "in 2 minutes", "in 59 minutes", "in 1 hour", "in 1 hour", "in 2 hours", "in 5 hours",
  ]);
  expect(until(61, "de")).toBe("in 2 Minuten");
});

let buildEventSlideModel: typeof import("../src/features/admin/lib/instagramSlides").buildEventSlideModel;
let getInstagramSlideLocale: typeof import("../src/features/admin/lib/instagramSlides").getInstagramSlideLocale;

const originalDoodles = process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS;
test.afterAll(() => {
  if (originalDoodles === undefined) delete process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS;
  else process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS = originalDoodles;
});
test.beforeAll(() => {
  const directory = new URL("../public/icons/club-categories/", import.meta.url);
  process.env.NEXT_PUBLIC_CLUB_CATEGORY_DOODLE_SVGS = JSON.stringify(Object.fromEntries(
    readdirSync(directory).filter(name => name.endsWith(".svg")).map(name => [`/icons/club-categories/${name}`, readFileSync(new URL(name, directory), "utf8")]),
  ));
  const originalLogo = process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
  try {
    // The module captures the real build asset during import. Keep its large
    // SVG out of the runner environment inherited by Playwright subprocesses.
    process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = readFileSync(new URL("../public/instagram-cover-logo.svg", import.meta.url), "utf8");
    const require = createRequire(import.meta.url);
    ({ buildEventSlideModel, getInstagramSlideLocale } = require("../src/features/admin/lib/instagramSlides"));
  } finally {
    if (originalLogo === undefined) delete process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG;
    else process.env.NEXT_PUBLIC_INSTAGRAM_COVER_LOGO_SVG = originalLogo;
  }
});

const timeZone = "America/Edmonton";
const event = {
  id: 1, category: "Business", title: "Alberta midnight event", school: "ualberta",
  occurrences: [{ id: "session", dtstart_utc: "2026-09-15T05:30:00Z", dtend_utc: "2026-09-15T07:00:00Z" }],
} as Event;

test("school clock controls display, not the live instant", () => {
  const now = new Date("2026-09-15T05:00:00Z");
  expect(formatCardDate(event, timeZone, "en-US", now)).toBe("Today");
  expect(getEventDateSection(event, timeZone, now)).toEqual({ kind: "today" });
  expect(formatCardTime(event, timeZone)).toContain("Sep 14");
  expect(formatCardTime(event, timeZone)).toContain("Sep 15");
  expect(formatCardTime(event, timeZone)).not.toContain("MDT");
  expect(isEventHappeningNow(event, new Date("2026-09-15T06:00:00Z"))).toBe(true);
  expect(isEventHappeningNow(event, now)).toBe(false);
});

test("a day without an hour is on until it is over at its school, and never live", () => {
  const days = (ends: boolean) => ({
    ...event, school: "uwindsor",
    occurrences: ["02", "03"].map((day) => ({
      id: day, dtstart_utc: `2027-01-${day}T05:00:00Z`, dtend_utc: null,
      ...(ends && { day_ends_utc: `2027-01-0${Number(day) + 1}T04:59:59Z` }),
    })),
  }) as Event;
  const shown = (event: Event, iso: string) => {
    const now = new Date(iso);
    return [
      getPrimaryOccurrence(event, now)?.id, getEventDateSection(event, "America/Toronto", now)?.kind,
      isEventHappeningNow(event, now), hasActiveEventOccurrence(event, now.getTime()),
    ];
  };
  const lawGames = days(true);
  // 12:52 AM, 9 AM and the last second of the first day, then the second day.
  for (const time of ["2027-01-02T05:52:00Z", "2027-01-02T14:00:00Z", "2027-01-03T04:59:59Z"]) {
    expect(shown(lawGames, time), time).toEqual(["02", "today", false, true]);
  }
  expect(shown(lawGames, "2027-01-03T05:00:00Z")).toEqual(["03", "today", false, true]);
  expect(shown(lawGames, "2027-01-04T05:00:00Z")).toEqual(["02", undefined, false, false]);
  // One that starts at a given midnight is live, and off the list three hours after it.
  const party = days(false);
  expect(shown(party, "2027-01-02T05:52:00Z")).toEqual(["02", "today", true, true]);
  expect(shown(party, "2027-01-02T14:00:00Z")).toEqual(["03", "tomorrow", false, true]);
});

test("a card's date keeps its month on a small phone: a weekday too long for it is shortened", () => {
  const event = { occurrences: [{ dtstart_utc: "2027-01-11T17:00:00Z" }] };
  const date = (locale: string) => formatCardDate(event, "America/Toronto", locale, new Date("2026-12-31T12:00:00Z"));
  expect(date("en")).toBe("Monday, Jan 11");
  expect(date("ru")).toBe("пн, 11 янв.");
  expect(date("pt")).toBe("seg., 11 de jan.");
});

test("a card's date and time reuse their Intl formatters instead of building new ones", () => {
  const now = new Date("2026-09-15T05:00:00Z");
  formatCardDate(event, timeZone, "en-US", now);
  formatCardTime(event, timeZone);
  const OriginalDateTimeFormat = Intl.DateTimeFormat;
  const OriginalRelativeTimeFormat = Intl.RelativeTimeFormat;
  let built = 0;
  Intl.DateTimeFormat = new Proxy(OriginalDateTimeFormat, { construct: (target, args) => { built += 1; return new target(...args); } });
  Intl.RelativeTimeFormat = new Proxy(OriginalRelativeTimeFormat, { construct: (target, args) => { built += 1; return new target(...args); } });
  try {
    for (let card = 0; card < 50; card += 1) {
      expect(formatCardDate(event, timeZone, "en-US", now)).toBe("Today");
      expect(formatCardTime(event, timeZone)).toContain("Sep 15");
    }
  } finally {
    Intl.DateTimeFormat = OriginalDateTimeFormat;
    Intl.RelativeTimeFormat = OriginalRelativeTimeFormat;
  }
  expect(built).toBe(0);
});

test("school-local form values round-trip to UTC and reject nonexistent DST times", () => {
  expect(toLocalDateTimeInput(event.occurrences[0].dtstart_utc, timeZone)).toBe("2026-09-14T23:30");
  expect(localDateTimeToUtc("2026-09-14T23:30", timeZone)).toBe("2026-09-15T05:30:00.000Z");
  expect(() => localDateTimeToUtc("2026-03-08T02:30", timeZone)).toThrow(RangeError);
  expect(localDateTimeToUtc("2026-03-08T03:30", timeZone)).toBe("2026-03-08T09:30:00.000Z");
});

test("editing an unchanged repeated DST hour preserves its exact instant", () => {
  const repeatedHourEvent = {
    ...event, school: "utsg",
    occurrences: [{ ...event.occurrences[0], dtstart_utc: "2026-11-01T06:30:25Z", dtend_utc: "2026-11-01T07:30:00Z" }],
  };
  const form = eventToFormData(repeatedHourEvent, "America/Toronto", null);
  expect(form.occurrences[0].dtstart_local).toBe("2026-11-01T01:30");
  expect(buildEventUpdatePayload(form).occurrences[0].dtstart_utc).toBe("2026-11-01T06:30:25Z");
});

test("date-only position deadlines never shift to another calendar date", () => {
  const position = { deadline_date: "2026-09-15" } as Position;
  expect(formatPositionDeadlineBadge(position, "en-US", timeZone)).toBe("Sep 15");
});

test("a cross-school date filter evaluates each event in its own school", () => {
  const events = ["ualberta", "uwaterloo"].map((school, index) => ({
    ...event, id: index + 1, school,
    occurrences: [{ ...event.occurrences[0], dtstart_utc: "2035-01-15T05:30:00Z", dtend_utc: null }],
  }));
  const filtered = filterEvents(events, {
    ...EMPTY_FILTER_STATE, dateFilter: "custom", customDate: "2035-01-14", customDateEnd: "2035-01-14",
    selectedCategories: [], selectedLocations: [], selectedFoods: [], selectedDays: [], selectedClubs: [],
    hasFoodFilter: false, goingFilter: false, goingEventIds: [], campusSeasonOptions: [],
  }, school => school === "ualberta" ? timeZone : "America/Toronto");
  expect(filtered.map(item => item.school)).toEqual(["ualberta"]);
});

test("Instagram slides show both endpoints in the school's timezone across midnight", async () => {
  const slide = await buildEventSlideModel({ ...event, ...event.occurrences[0], id: event.id, tz: timeZone }, "en");
  expect(slide.dateLine).toBe("Monday, September 14");
  expect(slide.timeLine).toContain("Sep 14, 11:30 PM");
  expect(slide.timeLine).toContain("Sep 15, 1:00 AM");
  expect(slide.timeLine).not.toMatch(/[\u2009\u202f]/);
});

test("Instagram translations stay school-scoped across concurrent English and French renders", async () => {
  const input = {
    id: 1, school: "ulaval", tz: "America/Toronto", title: "Original title",
    dtstart_utc: "2026-09-18T22:30:00Z", dtend_utc: "2026-09-19T00:00:00Z",
    category: "Arts & Culture", cancelled: true, food: ["yes"], registration: true,
  };
  const [french, english, locale] = await Promise.all([
    buildEventSlideModel(input, "fr"), buildEventSlideModel(input, "en"), getInstagramSlideLocale("fr"),
  ]);
  expect(french.dateLine).toBe("vendredi 18 septembre");
  expect(french.timeLine).toContain("18:30");
  expect(french.timeLine).toContain("20:00");
  expect(french.category.label).toBe("Arts");
  expect(french.badges).toEqual(["Annulé", "Nourriture", "Inscription"]);
  expect(french.title).toBe(input.title);
  expect(english.category.label).toBe("Arts");
  expect(english.badges).toEqual(["Cancelled", "Food", "Registration"]);
  await expect(buildEventSlideModel({ ...input, category: null }, "fr")).rejects.toThrow("valid category");
  expect(locale.language).toBe("fr");
  expect(await getInstagramSlideLocale("fr")).toBe(locale);
});

test("event time ranges preserve both sides of a repeated DST hour", async () => {
  const occurrence = { dtstart_utc: "2026-11-01T05:30:00Z", dtend_utc: "2026-11-01T06:30:00Z" };
  const time = formatCardTime({ occurrences: [occurrence] }, "America/Toronto");
  expect(time).toContain("1:30 AM EDT");
  expect(time).toContain("1:30 AM EST");
  const slide = await buildEventSlideModel({ id: 1, category: "Business", tz: "America/Toronto", ...occurrence }, "en");
  expect(slide.timeLine).toBe(time);
});

test("carousel slides print the date the carousel promotes, never a passed one", () => {
  const now = new Date("2026-12-09T14:35:00Z");
  const hours = (count: number) => new Date(now.getTime() + count * 3_600_000).toISOString();
  const dated = (...dates: [string, string | null][]) => ({
    id: 1,
    occurrences: dates.map(([dtstart_utc, dtend_utc], index) => ({ id: `date-${index}`, dtstart_utc, dtend_utc })),
  }) as unknown as Event;
  const start = (event: Event) => promotedOccurrence(event, now)?.dtstart_utc;
  // Yesterday's date has passed and today's starts within the lead time: the
  // next one in the window, however the dates are stored.
  expect(start(dated([hours(-24), hours(-21)], [hours(2), null], [hours(72), null]))).toBe(hours(72));
  expect(start(dated([hours(72), null], [hours(-24), null]))).toBe(hours(72));
  // None in the window: the next to start; only one under way: that one.
  expect(start(dated([hours(-24), null], [hours(2), null]))).toBe(hours(2));
  expect(start(dated([hours(-24), null], [hours(24 * 30), null]))).toBe(hours(24 * 30));
  expect(start(dated([hours(-2), hours(1)]))).toBe(hours(-2));
  expect(start(dated([hours(-48), hours(-47)]))).toBeUndefined();
});

test("Instagram slides omit unknown end times and reject a missing school timezone", async () => {
  const input = { id: 1, category: "Business", tz: timeZone, dtstart_utc: "2026-09-18T22:30:00Z" };
  const withoutEnd = await buildEventSlideModel(input, "en");
  expect(withoutEnd.timeLine).toBe("4:30 PM");
  const invalidEnd = await buildEventSlideModel({ ...input, dtend_utc: "invalid" }, "en");
  expect(invalidEnd.timeLine).toBe(withoutEnd.timeLine);
  expect((await buildEventSlideModel({ ...input, dtstart_utc: null }, "fr")).dateLine).toBe("");
  await expect(buildEventSlideModel({ ...input, tz: "" }, "en")).rejects.toThrow("School timezone is required");
});

test("ordinary ranges use compact localized times without redundant zone labels", () => {
  const input = { occurrences: [{ dtstart_utc: "2026-09-21T22:00:00Z", dtend_utc: "2026-09-22T00:00:00Z" }] };
  expect(formatCardTime(input, "America/Toronto")).toBe("6:00-8:00 PM");
  expect(formatCardTime(input, "America/Toronto", "fr")).toBe("18:00-20:00");
});

test("a day without an hour is named alone, in every language", () => {
  const now = new Date("2027-01-02T17:00:00Z");
  const day = (dtstart_utc: string, dtend_utc: string | null = null) => ({ dtstart_utc, dtend_utc });
  const midnight = "2027-01-15T05:00:00Z";
  const languages = readdirSync(new URL("../src/features/events/locales/", import.meta.url)).map((file) => file.replace(".json", ""));
  expect(languages.length).toBeGreaterThanOrEqual(40);
  // No end, one at the start, at 11:59 PM, or at the midnight that follows: none names an hour.
  for (const end of [null, midnight, "2027-01-16T04:59:00Z", "2027-01-16T05:00:00Z"]) {
    const event = { occurrences: [day(midnight, end)] };
    expect(daysWithoutHour(event.occurrences[0], "America/Toronto")).toEqual({ first: "2027-01-15", last: "2027-01-15" });
    for (const language of languages) {
      expect(formatCardTime(event, "America/Toronto", language, now)).toBe("");
      expect(formatCardWhen(event, "America/Toronto", language, now)).toBe(formatCardDate(event, "America/Toronto", language, now));
    }
  }
  expect(formatOccurrence(day(midnight), "America/Toronto", "en", now)).toBe("Friday, Jan 15");
  // Several days keep their last one.
  const trip = { occurrences: [day("2027-01-27T05:00:00Z", "2027-02-03T05:00:00Z")] };
  expect(formatCardTime(trip, "America/Toronto", "en", now)).toBe("Jan 27-Feb 2");
  // An hour that was given stays: a party from midnight to 3 AM, a deadline at 11:59 PM, and the
  // same instant at a school where it is not midnight.
  expect(formatCardTime({ occurrences: [day(midnight, "2027-01-15T08:00:00Z")] }, "America/Toronto", "en", now)).toBe("12:00-3:00 AM");
  expect(formatCardTime({ occurrences: [day("2027-01-16T04:59:00Z")] }, "America/Toronto", "en", now)).toBe("11:59 PM");
  expect(formatCardTime({ occurrences: [day(midnight)] }, "America/Halifax", "en", now)).toBe("1:00 AM");
});

test("calendar files and Google Calendar hold a day without an hour as a whole day", () => {
  const event = (dtstart_utc: string, dtend_utc: string | null) =>
    ({ id: 1, title: "Ski Trip", location: "Tremblant", description: "", occurrences: [{ id: "1", dtstart_utc, dtend_utc }] }) as unknown as Event;
  const dates = (listing: Event) => [
    ...generateICS(listing, "America/Toronto").split("\r\n").filter((line) => /^DT(START|END)/.test(line)),
    new URL(buildGoogleCalendarUrl(listing, "America/Toronto")).searchParams.get("dates"),
  ];
  expect(dates(event("2027-01-15T05:00:00Z", null)))
    .toEqual(["DTSTART;VALUE=DATE:20270115", "DTEND;VALUE=DATE:20270116", "20270115/20270116"]);
  expect(dates(event("2027-01-30T05:00:00Z", "2027-02-01T04:59:00Z")))
    .toEqual(["DTSTART;VALUE=DATE:20270130", "DTEND;VALUE=DATE:20270201", "20270130/20270201"]);
  expect(dates(event("2027-01-15T23:00:00Z", null)))
    .toEqual(["DTSTART:20270115T230000Z", "20270115T230000Z/20270115T230000Z"]);
});

test("published slides use the posting account before club or school identity", async () => {
  const input = {
    id: 1, category: "Business", tz: timeZone, school: "ualberta",
    ig_handle: "  @@posting.account  ", club_ig: "@club.account", club: "Campus Club",
  };
  expect((await buildEventSlideModel(input, "en")).author).toBe("posting.account");
  expect((await buildEventSlideModel({ ...input, ig_handle: "https://www.instagram.com/posting.account/?hl=en" }, "en")).author).toBe("posting.account");
  expect((await buildEventSlideModel({ ...input, ig_handle: null, club_ig: "https://instagram.com/club.account/" }, "en")).author).toBe("club.account");
  expect((await buildEventSlideModel({ ...input, ig_handle: "https://outside.example/account" }, "en")).author).toBe("club.account");
  expect((await buildEventSlideModel({ ...input, ig_handle: " @ " }, "fr")).author).toBe("club.account");
  expect((await buildEventSlideModel({ ...input, ig_handle: null, club_ig: " " }, "en")).author).toBe("Campus Club");
  expect((await buildEventSlideModel({ ...input, ig_handle: null, club_ig: null, club: " " }, "en")).author).toBe("ualberta.wat2do.io");
});

test("published slides preserve host attribution and omit removed comment text", async () => {
  const input = {
    id: 1, category: "Business", tz: timeZone, school: "ualberta", title: "Campus event",
    description: " Meet the team.\n\nBring your questions. ",
    club_logo_url: "https://example.com/club.png", source_image_url: "https://example.com/event.png",
  };
  for (const language of ["en", "fr"] as const) {
    const slide = await buildEventSlideModel(input, language);
    expect(slide).not.toHaveProperty("description");
    expect(slide.avatarSrc).toBe(input.club_logo_url);
    expect(slide.imageSrc).toBe(input.source_image_url);
    expect(slide.siteName).toBe("ualberta.wat2do.io");
    const prepared = await buildEventSlideModel(input, language, "data:image/png;base64,poster", "data:image/png;base64,avatar");
    expect(prepared.imageSrc).toBe("data:image/png;base64,poster");
    expect(prepared.avatarSrc).toBe("data:image/png;base64,avatar");
    const sparse = await buildEventSlideModel({ ...input, description: null, club_logo_url: null }, language);
    expect(sparse.title).toBe(input.title);
    expect(sparse.avatarSrc).toBe("");
  }
});


test("Memorial Instagram slides use French and Newfoundland local time", async () => {
  const slide = await buildEventSlideModel({
    id: 1, category: "Business", school: "mun", tz: "America/St_Johns", title: "Campus event",
    dtstart_utc: "2026-09-23T22:00:00Z", registration: true,
  }, "fr");
  expect(slide.dateLine).toBe("mercredi 23 septembre");
  expect(slide.timeLine).toContain("19:30");
  expect(slide.badges).toContain("Inscription");
});

for (const category of [undefined, null, "", "   ", "Events", "Unknown"]) {
  test(`Instagram slides reject an invalid category: ${category}`, async () => {
    await expect(buildEventSlideModel({ id: 1, tz: timeZone, category }, "en")).rejects.toThrow("valid category");
  });
}

test("every supported Instagram category keeps its localized label and colour", async () => {
  for (const category of DEFAULT_APP_CONSTANTS.event_categories) {
    for (const language of ["en", "fr"] as const) {
      const slide = await buildEventSlideModel({ id: 1, tz: timeZone, category }, language);
      expect(slide.category.color).toBe(getClubCategoryConfig(category).color);
      expect(slide.category.color).not.toBe("#E8E8E8");
      expect(slide.category.label).not.toMatch(/^(Events|Événements)$/);
      expect(slide.category.label).not.toBe("");
    }
  }
});


test("Instagram artwork preserves original copy, bounded lines and distinct stable shapes", async () => {
  const context = { school: { name: "University of Alberta", primary_color: "#154734", secondary_color: "#FFDB05" } };
  const input = { id: 1, category: "Business", tz: timeZone, school: "ualberta", sticker_labels: ["Free Pizza", "Reg. Required", "Cash Prizes", "Meet Friends"] };
  const en = await buildEventSlideModel(input, "en", undefined, undefined, context);
  const again = await buildEventSlideModel(input, "en", undefined, undefined, context);
  expect(en.colors).toEqual({ primary: "#154734", secondary: "#FFDB05" });
  expect(en.doodleIcons).toHaveLength(42);
  expect(en.stickers.map(sticker => sticker.label)).toEqual(input.sticker_labels);
  expect(en.stickers[1].lines).toEqual(["Reg.", "Required"]);
  expect(new Set(en.stickers.map(sticker => sticker.shape)).size).toBe(4);
  expect(again.stickers).toEqual(en.stickers);
  for (const sticker of en.stickers) {
    expect(sticker.lines.length).toBeLessThanOrEqual(2);
    for (const line of sticker.lines) expect([...line].length).toBeLessThanOrEqual(12);
  }
  await expect(buildEventSlideModel({ ...input, sticker_labels: ["Registrations Required"] }, "en")).rejects.toThrow("artwork text bounds");
});


test("Instagram sticker styles follow meaning while placement varies safely by event", async () => {
  const base = { id: 1, category: "Business", tz: timeZone, school: "ualberta" };
  for (const labels of [["Reg. Required", "RSVP Required", "Inscr. Req."], ["Free Pizza", "Free Food", "Food Included"], ["Free", "$5 Entry", "Price TBD"], ["Meet Friends", "Networking", "Meet People"], ["Bookmark Art", "bookmark art"]]) {
    const styles = [];
    for (const [index, label] of labels.entries()) {
      const model = await buildEventSlideModel({ ...base, id: 31 + index, sticker_labels: [label] }, "en");
      styles.push({ shape: model.stickers[0].shape, color: model.stickers[0].styleSeed });
    }
    expect(styles.every(style => JSON.stringify(style) === JSON.stringify(styles[0]))).toBe(true);
  }
  for (const poster of [{ width: 768, height: 960 }, { width: 540, height: 960 }, { width: 888, height: 500 }]) {
    for (const count of [1, 2, 3, 4]) {
      const placements = new Set<string>();
      for (let id = 1; id <= 100; id++) {
        const context = { school: { name: "University of Alberta", primary_color: "#154734", secondary_color: "#FFDB05" }, poster };
        const labels = ["Free", "Free Pizza", "Reg. Required", "Cash Prizes"].slice(0, count);
        const model = await buildEventSlideModel({ ...base, id, sticker_labels: labels }, "en", undefined, undefined, context);
        const footerTop = (1350 - (132 + poster.height + 130)) / 2 + 132 + poster.height;
        const posterLeft = (1080 - poster.width) / 2;
        const bounds = model.stickers.map(sticker => {
          const angle = Math.abs(sticker.rotation) * Math.PI / 180;
          const width = (208 * Math.cos(angle) + 90 * Math.sin(angle)) * sticker.scale;
          const height = (90 * Math.cos(angle) + 208 * Math.sin(angle)) * sticker.scale;
          return { left: sticker.left + 104 - width / 2, top: sticker.top + 45 - height / 2, width, height };
        });
        placements.add(JSON.stringify(model.stickers.map(({ left, top, rotation, scale }) => ({ left, top, rotation, scale }))));
        for (const [index, box] of bounds.entries()) {
          expect(box.left).toBeGreaterThan(posterLeft);
          expect(box.top).toBeGreaterThan(footerTop);
          expect(box.left + box.width).toBeLessThan(posterLeft + poster.width);
          expect(box.top + box.height).toBeLessThan(footerTop + 130);
          for (const other of bounds.slice(index + 1)) {
            expect(box.left + box.width <= other.left || other.left + other.width <= box.left || box.top + box.height <= other.top || other.top + other.height <= box.top).toBe(true);
          }
        }
      }
      expect(placements.size).toBeGreaterThanOrEqual(90);
    }
  }
});

test("a week's heading names its days in the language's own order", () => {
  const range = (_key: string, days?: Record<string, unknown>) => `${days?.start} - ${days?.end}`;
  const heading = (locale: string) =>
    formatEventDateSectionRange(Date.UTC(2027, 0, 4), Date.UTC(2027, 0, 10), range, locale);

  expect(heading("en-US")).toBe("Mon Jan 4 - Sun Jan 10");
  expect(heading("de")).toBe("Mo., 4. Jan. - So., 10. Jan.");
  expect(heading("zh")).toBe("1月4日周一 - 1月10日周日");
  expect(heading("ko")).toBe("1월 4일 (월) - 1월 10일 (일)");
});

test("a day of the month reads as a sentence says it", () => {
  expect(["en", "fr", "de"].map((language) => formatDayOfMonth(1, language))).toEqual(["1st", "1er", "1"]);
  expect(formatDayOfMonth(15, "fr")).toBe("15");
});

test("every language dates a campus event on the Gregorian calendar, in its own digits", () => {
  // Persian and Thai would otherwise say 19 Dey 1405 and the year 2570 for January 9, 2027.
  const days = ["en", "fa", "th"].map((language) => formatCalendarDay("2027-01-09", language, { weekday: undefined }));
  expect(days).toEqual(["January 9, 2027", "\u06f9 \u0698\u0627\u0646\u0648\u06cc\u0647\u0654 \u06f2\u06f0\u06f2\u06f7", "9 \u0e21\u0e01\u0e23\u0e32\u0e04\u0e21 2027"]);
});

test("a countdown is written in the reader's language", () => {
  const minutes = (count: number) => count * 60_000;
  expect(formatCountdown(minutes(3 * 1440 + 4 * 60 + 5), 0, "en")).toBe("3d 4h");
  expect(formatCountdown(minutes(15 * 60 + 34), 0, "en")).toBe("15h 34m");
  expect(formatCountdown(minutes(12), 0, "en")).toBe("12m");
  expect(formatCountdown(0, 0, "en")).toBeNull();
  expect(formatCountdown(minutes(3 * 1440 + 4 * 60), 0, "zh")).toBe("3\u5929 4\u5c0f\u65f6");
});

test("a number inside a sentence has the digits its language writes, and no separators", async () => {
  const i18n = (await import("../src/shared/lib/i18n")).default.cloneInstance({ forkResourceStore: true });
  for (const language of ["fa", "en"]) i18n.addResourceBundle(language, "translation", { left: "{{count}} / {{name}}" });
  expect(i18n.t("left", { count: 2027, name: "7", lng: "fa" })).toBe("\u06f2\u06f0\u06f2\u06f7 / 7");
  expect(i18n.t("left", { count: 2027, name: "7", lng: "en" })).toBe("2027 / 7");
});
