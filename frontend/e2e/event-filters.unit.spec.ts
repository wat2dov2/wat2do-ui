import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { expect, test } from "@playwright/test";
import { resolveHostScope, type NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import type { Event, EventHostScope } from "../src/shared/types";
import type { SchoolSummary } from "../src/shared/api/schools.api";
import { buildClubOptions, buildLocationOptions, filterEvents, isInHostChoice, sortEvents } from "../src/features/search/api/searchService";
import { clearNarrowingFilterState, EMPTY_FILTER_STATE, feedFilterAvailability, isPickedStartFrom, isSameFilterState, normalizeFilterState, resolveCampusSeasonFilters, resolveVarsityGamesFilter, storeStatesToFilterState } from "../src/features/search/api/filterService";
import { eventFiltersChanged, useSearchStore } from "../src/features/search/store/search.store";
import { useEventsStore } from "../src/features/events/store/events.store";
import { getFilterCounts } from "../src/shared/utils/filter";
import { textSearch } from "../src/shared/utils/textSearch";
import { controlBox } from "../src/shared/config/controlBox";
import { hasActiveEventOccurrence, newlyAddedSince } from "../src/shared/utils/date";
import { EVENT_HOST_SCOPES, getEventFilterCategories, getEventQuickFilters, START_FROM_NOW } from "../src/shared/constants/eventFilters";

const events = [
  { id: 1, location: "Student Centre", price: 0, food: ["Pizza"] },
  { id: 2, location: " Online via ZOOM ", price: 0, food: [] },
  { id: 3, location: "Google Meet", price: 10, food: [] },
  { id: 4, location: null, price: 0, food: [] },
  { id: 5, location: " ", price: 0, food: [] },
].map(event => ({ ...event, title: "Workshop", school: "uwaterloo", occurrences: [] }) as unknown as Event);

function visibleEvents() {
  return filterEvents(events, {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [],
  }, () => "America/Toronto", { 1: { going_count: 5 }, 2: { going_count: 2 } }).map(event => event.id);
}

const originalNow = Date.now;
test("a search across words starts where a word starts", () => {
  for (const [text, search] of [
    ["Mending Workshop: if you can sew", "shopify"],
    ["Mending Workshop: if you can sew", "shop if y"],
    ["Bus Trip Evening", "stripe"],
    ["Women's Basketball", "mens basketball"],
    ["Banana Ana", "anaana"],
  ] as const) {
    expect(textSearch(search)([text]), `${text}: ${search}`).toBe(false);
    expect(textSearch(search)([], [text]), `${text}: ${search}`).toBe(false);
  }
  for (const [text, search] of [
    ["Shopify Info Session", "shopify"],
    ["Mending Workshop: if you can sew", "shop"],
    ["Mending Workshop: if you can sew", "workshop if y"],
    ["Hack the North", "hackthenorth"],
    ["Hack the North", "hack the n"],
    ["UW DataScience Night", "science"],
    ["@uw_datascience.club", "datascienceclub"],
    ["L'École de musique", "ecole de mus"],
    ["Don't Panic", "dont pan"],
    ["K-12 Tutoring", "k12"],
    ["Banana Ana Ana", "anaana"],
  ] as const) {
    expect(textSearch(search)([], [text]), `${text}: ${search}`).toBe(true);
  }
});

test("compact club search finds Hip Hop events with spaces and punctuation", () => {
  const hipHop = { ...events[0], club: "Hip Hop, UW", title: "2nd BOT Session" };
  for (const searchQuery of ["hiphop", "hip-hop", "hip hop", "HIPHOP"]) {
    const result = filterEvents([hipHop], {
      ...useSearchStore.getState(), searchQuery, goingEventIds: [], campusSeasonOptions: [],
    }, () => "America/Toronto");
    expect(result.map(event => event.id)).toEqual([hipHop.id]);
  }
});
test.beforeEach(() => {
  Date.now = () => Date.parse("2026-09-28T04:00:00Z");
  useSearchStore.getState().setFilterState(EMPTY_FILTER_STATE);
});
test.afterEach(() => { Date.now = originalNow; });

test("removed format filters in legacy handoffs cannot silently narrow the event list", () => {
  const legacyFilters = JSON.parse('{"eventFormat":"online","sortOrder":"desc"}');
  useSearchStore.getState().setFilterState(normalizeFilterState(legacyFilters));
  expect(visibleEvents()).toEqual([1, 2, 3, 4, 5]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
  const handoff = storeStatesToFilterState(useSearchStore.getState());
  expect(handoff).not.toHaveProperty("eventFormat");
  expect(handoff.sortOrder).toBe("desc");
});

test("removed Media category filters cannot survive a saved handoff and silently narrow events", () => {
  const categories = ["Business", "Media & Web", "Arts & Culture"];
  expect(getEventFilterCategories(categories)).toEqual(["Business", "Arts & Culture"]);
  expect(categories).toContain("Media & Web");
  useSearchStore.getState().setFilterState(normalizeFilterState({ categories: ["Media & Web"] }));
  expect(visibleEvents()).toEqual([1, 2, 3, 4, 5]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
  expect(storeStatesToFilterState(useSearchStore.getState()).categories).toEqual([]);
  expect(normalizeFilterState({ categories }).categories).toEqual(["Business", "Arts & Culture"]);
});

test("Free, Food and minimum Going filters still combine and clear", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, maxPrice: "0", minGoing: 2 });
  expect(visibleEvents()).toEqual([1, 2]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, maxPrice: "0", hasFood: true, minGoing: 5 });
  expect(visibleEvents()).toEqual([1]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(3);
  useSearchStore.getState().setFilterState(clearNarrowingFilterState(storeStatesToFilterState(useSearchStore.getState())));
  expect(visibleEvents()).toHaveLength(5);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
});

test("price thresholds include the boundary, combine with other filters, and clear through shared state", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "9" });
  expect(visibleEvents()).toEqual([3]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "10" });
  expect(visibleEvents()).toEqual([3]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, maxPrice: "0" });
  expect(visibleEvents()).toEqual([1, 2, 4, 5]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, maxPrice: "0", hasFood: true });
  expect(visibleEvents()).toEqual([1]);
  const handoff = storeStatesToFilterState(useSearchStore.getState());
  expect(normalizeFilterState(JSON.parse(JSON.stringify(handoff))).maxPrice).toBe("0");
  useSearchStore.getState().setFilterState(clearNarrowingFilterState(handoff));
  expect(visibleEvents()).toEqual([1, 2, 3, 4, 5]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
});

test("minimum zero includes every event and both price bounds work independently", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "0" });
  expect(visibleEvents()).toEqual([1, 2, 3, 4, 5]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "0", maxPrice: "0" });
  expect(visibleEvents()).toEqual([1, 2, 4, 5]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "10", maxPrice: "10" });
  expect(visibleEvents()).toEqual([3]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, maxPrice: "9.99" });
  expect(visibleEvents()).toEqual([1, 2, 4, 5]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "10.01" });
  expect(visibleEvents()).toEqual([]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "11", maxPrice: "10" });
  expect(visibleEvents()).toEqual([]);
});

const discoveryEvents = [
  { id: 11, title: "Employer booth with free pizza", employers_on_campus: true, sports_game: false, price: 10, food: ["Pizza"] },
  { id: 12, title: "Free campus lunch", food: ["Lunch"], employers_on_campus: false, sports_game: false, price: 0 },
  { id: 13, title: "Official varsity basketball match", employers_on_campus: false, sports_game: true },
  { id: 14, title: "Free career workshop", category: "Business", price: 0, food: ["Pizza"], employers_on_campus: null, sports_game: null },
  { id: 15, title: "Sports watch party", category: "Health", sports_game: false, registration: true },
  { id: 16, title: "Unclassified event" },
  { id: 17, title: "Intramural basketball match", sports_game: false },
  { id: 18, title: "Club-team basketball tournament", sports_game: false },
  { id: 19, title: "Recreational basketball game", sports_game: false },
  { id: 20, title: "Varsity basketball practice", sports_game: false },
  { id: 21, title: "Varsity basketball tryouts", sports_game: false },
  { id: 22, title: "Basketball match with unconfirmed varsity participation", sports_game: null },
].map(event => ({ ...event, location: "Student Centre", school: "uwaterloo", occurrences: [] }) as unknown as Event);

function discoveryResults() {
  return filterEvents(discoveryEvents, { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto")
    .map(event => event.id);
}

for (const [filter, expected] of [
  ["employersOnCampus", [11]],
  ["registration", [15]],
  ["sportsGame", [13]],
] as const) {
  test(`${filter} uses explicit metadata and survives filter handoff and clearing`, () => {
    useSearchStore.getState().setFilterState(normalizeFilterState({ [filter]: true }));
    expect(discoveryResults()).toEqual(expected);
    expect(getFilterCounts(useSearchStore.getState())).toBe(1);
    const handoff = storeStatesToFilterState(useSearchStore.getState());
    expect(normalizeFilterState(JSON.parse(JSON.stringify(handoff)))[filter]).toBe(true);
    useSearchStore.getState().setFilterState(clearNarrowingFilterState(handoff));
    expect(discoveryResults()).toHaveLength(discoveryEvents.length);
    expect(getFilterCounts(useSearchStore.getState())).toBe(0);
    expect(normalizeFilterState({ [filter]: "true" })[filter]).toBe(false);
  });
}

test("Food plus Free intersects employer/varsity filters", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, employersOnCampus: true, hasFood: true, maxPrice: "0" });
  expect(discoveryResults()).toEqual([]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(3);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hasFood: true, maxPrice: "0" });
  expect(discoveryResults()).toEqual([12, 14]);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, employersOnCampus: true, sportsGame: true });
  expect(discoveryResults()).toEqual([]);
});

const recurringEvents = [
  // Weekly series spanning exactly three weeks (21 days): recurring.
  { id: 31, title: "Weekly yoga", occurrences: [
    { dtstart_utc: "2026-09-01T16:00:00Z", dtend_utc: "2026-09-01T17:00:00Z" },
    { dtstart_utc: "2026-09-08T16:00:00Z", dtend_utc: "2026-09-08T17:00:00Z" },
    { dtstart_utc: "2026-09-22T16:00:00Z", dtend_utc: "2026-09-22T17:00:00Z" },
  ] },
  // Single occurrence: not recurring.
  { id: 32, title: "One-off gala", occurrences: [
    { dtstart_utc: "2026-09-10T23:00:00Z", dtend_utc: "2026-09-11T02:00:00Z" },
  ] },
  // Multi-day conference spanning two days: not recurring.
  { id: 33, title: "Three-day conference", occurrences: [
    { dtstart_utc: "2026-09-01T14:00:00Z", dtend_utc: "2026-09-01T18:00:00Z" },
    { dtstart_utc: "2026-09-02T14:00:00Z", dtend_utc: "2026-09-02T18:00:00Z" },
    { dtstart_utc: "2026-09-03T14:00:00Z", dtend_utc: "2026-09-03T18:00:00Z" },
  ] },
  // Two sessions 20 days apart, just under three weeks: not recurring.
  { id: 34, title: "Almost recurring", occurrences: [
    { dtstart_utc: "2026-09-01T16:00:00Z", dtend_utc: "2026-09-01T17:00:00Z" },
    { dtstart_utc: "2026-09-21T16:00:00Z", dtend_utc: "2026-09-21T17:00:00Z" },
  ] },
].map(event => ({ ...event, location: "Student Centre", school: "uwaterloo" }) as unknown as Event);

test("the start filter hides ended events by default, counts only once moved, and clears back to now", () => {
  const hourMs = 3_600_000;
  const now = Date.parse("2026-09-28T04:00:00Z");
  const dated = [[41, -50], [42, -20], [43, 3]].map(([id, hoursFromNow]) => ({
    ...events[0], id, occurrences: [{
      dtstart_utc: new Date(now + hoursFromNow * hourMs).toISOString(),
      dtend_utc: new Date(now + (hoursFromNow + 1) * hourMs).toISOString(),
    }],
  }) as Event);
  const listed = () => filterEvents(dated, {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], startNowMs: now,
  }, () => "America/Toronto").map(event => event.id);

  // By default the start is the clock: ended events stay out and nothing reads as filtered.
  expect(EMPTY_FILTER_STATE.startFrom).toBe(START_FROM_NOW);
  expect(listed()).toEqual([43]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);

  // No start lists past events for the same search, and counts as a filter.
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, searchQuery: "workshop", startFrom: "" });
  expect(listed()).toEqual([41, 42, 43]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);

  // A picked school-local start (midnight Sep 27 in Toronto) keeps what is still on from then.
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, startFrom: "2026-09-27T00:00" });
  expect(listed()).toEqual([42, 43]);

  // Clear filters puts the start back on the clock.
  useSearchStore.getState().setFilterState(clearNarrowingFilterState(storeStatesToFilterState(useSearchStore.getState())));
  expect(useSearchStore.getState().startFrom).toBe(START_FROM_NOW);

  expect(normalizeFilterState({}).startFrom).toBe(START_FROM_NOW);
  expect(normalizeFilterState({ startFrom: "yesterday" }).startFrom).toBe(START_FROM_NOW);
  expect(normalizeFilterState({ startFrom: "2026-02-30T10:00" }).startFrom).toBe(START_FROM_NOW);
  expect(normalizeFilterState({ startFrom: "" }).startFrom).toBe("");
  expect(normalizeFilterState({ startFrom: "2026-09-27T18:30" }).startFrom).toBe("2026-09-27T18:30");
  // A year still being typed (0002, 0202) or far off is never a start.
  for (const value of ["0002-09-27T18:30", "0202-09-27T18:30", "9999-01-01T00:00"]) {
    expect(isPickedStartFrom(value)).toBe(false);
    expect(normalizeFilterState({ startFrom: value }).startFrom).toBe(START_FROM_NOW);
  }
  expect(isPickedStartFrom("2026-09-27T18:30")).toBe(true);
});

test("a custom date filter lists every event from its first day to its last, and the same day twice is that day alone", () => {
  const days = ["2035-01-13", "2035-01-14", "2035-01-15", "2035-01-16", "2035-01-17"];
  const dated = days.map((day, index) => ({
    ...events[0], id: 60 + index, occurrences: [{ id: 60 + index, dtstart_utc: `${day}T23:30:00Z`, dtend_utc: null }],
  }) as unknown as Event);
  const listed = (customDate: string, customDateEnd: string) => {
    useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, dateFilter: "custom", customDate, customDateEnd });
    return filterEvents(dated, {
      ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [],
    }, () => "America/Toronto").map(event => event.id);
  };
  expect(listed("2035-01-14", "2035-01-16")).toEqual([61, 62, 63]);
  expect(listed("2035-01-15", "2035-01-15")).toEqual([62]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);

  const kept = (customDateEnd?: unknown) =>
    normalizeFilterState({ dateFilter: "custom", customDate: "2035-01-14", customDateEnd }).customDateEnd;
  expect(kept("2035-01-16")).toBe("2035-01-16");
  // Kept before the filter took two days, or not a day after the first: the first day alone.
  for (const value of [undefined, "", "2035-01-13", "2035-02-30", 5]) expect(kept(value)).toBe("2035-01-14");
  expect(normalizeFilterState({ dateFilter: "today", customDate: "2035-01-14", customDateEnd: "2035-01-16" }))
    .toMatchObject({ customDate: "", customDateEnd: "" });
});

test("Recurring keeps only events whose occurrences span at least three weeks", () => {
  const recurringResults = () =>
    // Drawn before the first session, so the default start lists every series.
    filterEvents(recurringEvents, { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], startNowMs: Date.parse("2026-09-01T00:00:00Z") }, () => "America/Toronto")
      .map(event => event.id);

  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, recurring: true });
  expect(recurringResults()).toEqual([31]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);

  useSearchStore.getState().setFilterState(EMPTY_FILTER_STATE);
  expect(recurringResults()).toEqual([31, 32, 33, 34]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
});

const upcomingVarsityGame = {
  ...discoveryEvents[2],
  occurrences: [{ dtstart_utc: "2026-09-29T16:00:00Z", dtend_utc: "2026-09-29T18:00:00Z" }],
} as Event;

test("Varsity games availability requires an active or upcoming classified game at the current school", () => {
  const unrelated = [
    { ...upcomingVarsityGame, school: "mit" },
    { ...upcomingVarsityGame, sports_game: false },
    { ...upcomingVarsityGame, sports_game: null },
    { ...upcomingVarsityGame, occurrences: [{ dtstart_utc: "2026-09-27T16:00:00Z", dtend_utc: "2026-09-27T18:00:00Z" }] },
  ] as Event[];
  expect(resolveVarsityGamesFilter(feedFilterAvailability(unrelated, "uwaterloo"), Date.now(), true))
    .toEqual({ ready: true, available: false, selected: false });
  expect(resolveVarsityGamesFilter(feedFilterAvailability([upcomingVarsityGame], "uwaterloo"), Date.now(), true))
    .toEqual({ ready: true, available: true, selected: true });
  expect(resolveVarsityGamesFilter(feedFilterAvailability([upcomingVarsityGame], "uwaterloo"), Date.parse("2026-09-29T17:00:00Z"), false).available).toBe(true);
  expect(resolveVarsityGamesFilter(feedFilterAvailability([upcomingVarsityGame], "uwaterloo"), Date.parse("2026-09-29T18:00:01Z"), true).available).toBe(false);
});

test("Varsity availability uses all cached events and stays visible when another filter excludes games", () => {
  const cachedEvents = [...Array.from({ length: 100 }, (_, index) => ({ ...events[0], id: index + 100 })), upcomingVarsityGame];
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hasFood: true });
  const filtered = filterEvents(cachedEvents, {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [],
  }, () => "America/Toronto");
  expect(filtered).not.toContain(upcomingVarsityGame);
  const availability = resolveVarsityGamesFilter(feedFilterAvailability(cachedEvents, "uwaterloo"), Date.now(), false);
  expect(availability.available).toBe(true);
  expect(getEventQuickFilters({ sportsGameAvailable: availability.available }).map(filter => filter.id)).toContain("sportsGame");
});

test("pending feeds and hydration clocks hide Varsity without clearing staged selections", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, sportsGame: true });
  const selected = useSearchStore.getState().sportsGame;
  expect(resolveVarsityGamesFilter(null, Date.now(), selected))
    .toEqual({ ready: false, available: false, selected: false });
  expect(resolveVarsityGamesFilter(feedFilterAvailability([upcomingVarsityGame], "uwaterloo"), null, selected))
    .toEqual({ ready: false, available: false, selected: false });
  expect(useSearchStore.getState().sportsGame).toBe(true);
  expect(getEventQuickFilters().map(filter => filter.id)).not.toContain("sportsGame");
  expect(resolveVarsityGamesFilter(feedFilterAvailability([upcomingVarsityGame], "uwaterloo"), Date.now(), selected).selected).toBe(true);
});

test("a school without Varsity games clears stale narrowing and telemetry without a new user query", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, sportsGame: true });
  const state = useSearchStore.getState();
  const varsity = resolveVarsityGamesFilter(feedFilterAvailability(events, "uwaterloo"), Date.now(), state.sportsGame);
  expect(varsity.ready).toBe(true);
  const effective = { ...state, sportsGame: varsity.selected };
  expect(filterEvents(events, { ...effective, goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto")).toHaveLength(events.length);
  expect(getFilterCounts(effective)).toBe(0);
  expect(storeStatesToFilterState(effective).sportsGame).toBe(false);
  state.setFilterState(storeStatesToFilterState(effective), "normalization");
  expect(useSearchStore.getState().sportsGame).toBe(false);
  expect(useSearchStore.getState().queryRevision).toBe(state.queryRevision);
  expect(getEventQuickFilters({ profileCompleted: true, sportsGameAvailable: varsity.available }).map(filter => filter.id))
    .toContain("going");
  expect(getEventQuickFilters({ profileCompleted: true, sportsGameAvailable: varsity.available }).map(filter => filter.id))
    .not.toContain("sportsGame");
});

const campusSchool: SchoolSummary = {
  slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto", language: "en",
  primary_color: "#000000", secondary_color: "#ffffff", faculties: [], location_examples: [], email_domains: [],
  event_seasons: [
    { id: "homecoming", classification_id: "homecoming", labels: { en: "HOCO", fr: "Retrouvailles" }, display_windows: [{ start_date: "2026-09-28", end_date: "2026-09-29" }] },
    { id: "thanksgiving", classification_id: "holidays", labels: { en: "Thanksgiving" }, display_windows: [
      { start_date: "2026-09-28", end_date: "2026-09-29" },
    ] },
    { id: "winter_holidays", classification_id: "holidays", labels: { en: "Winter holidays" }, display_windows: [
      { start_date: "2026-12-01", end_date: "2026-12-31" },
    ] },
  ],
};

/** A feed with no events, where only the calendar decides season chips. */
const NO_FEED_EVENTS = feedFilterAvailability([], campusSchool.slug);

test("feed availability holds until the last qualifying event ends, at any time, as the events themselves would", () => {
  const school = { ...campusSchool, event_seasons: [{
    id: "exam_destress", classification_id: "exam_destress", labels: { en: "Exam de-stress" },
    display_windows: [{ start_date: "2026-09-01", end_date: "2026-11-01" }],
  }] } as SchoolSummary;
  const at = (iso: string) => Date.parse(iso);
  const feed = [
    { ...upcomingVarsityGame, id: 50 },
    { ...upcomingVarsityGame, id: 51, occurrences: [
      { dtstart_utc: "2026-09-29T20:00:00Z", dtend_utc: "2026-09-29T22:00:00Z" },
      // No end time: still on for the feed's visibility window after it starts.
      { dtstart_utc: "2026-10-02T20:00:00Z", dtend_utc: null },
    ] },
    { ...upcomingVarsityGame, id: 52, school: "mit", occurrences: [{ dtstart_utc: "2026-12-01T20:00:00Z", dtend_utc: null }] },
    { ...events[0], id: 53, campus_season_ids: ["exam_destress"], occurrences: [{ dtstart_utc: "2026-10-01T18:00:00Z", dtend_utc: "2026-10-01T19:00:00Z" }] },
    { ...events[0], id: 54, cancelled: true, campus_season_ids: ["exam_destress"], occurrences: [{ dtstart_utc: "2026-10-20T18:00:00Z", dtend_utc: "2026-10-20T19:00:00Z" }] },
  ] as Event[];
  const availability = feedFilterAvailability(feed, "uwaterloo");
  // Plain data, so the server can hand it to the page with the first screen.
  expect(JSON.parse(JSON.stringify(availability))).toEqual(availability);
  // The last moment event 51's session without an end is still on.
  const noEndOnUntil = at("2026-10-02T20:00:00Z") + controlBox.eventDiscovery.eventWithoutEndVisibilityMs;
  for (const nowMs of [at("2026-09-28T12:00:00Z"), at("2026-10-01T19:00:00Z"), at("2026-10-01T19:00:01Z"), noEndOnUntil, noEndOnUntil + 1000, at("2026-12-01T20:30:00Z")]) {
    const time = new Date(nowMs).toISOString();
    const varsityOn = feed.some(event => event.school === "uwaterloo" && event.sports_game === true && hasActiveEventOccurrence(event, nowMs));
    expect(resolveVarsityGamesFilter(availability, nowMs, true), time).toEqual({ ready: true, available: varsityOn, selected: varsityOn });
    const examOn = feed.some(event => !event.cancelled && event.campus_season_ids?.includes("exam_destress") && hasActiveEventOccurrence(event, nowMs));
    expect(resolveCampusSeasonFilters(school, nowMs, "en", ["exam_destress"], availability).selectedIds, time).toEqual(examOn ? ["exam_destress"] : []);
  }
  expect(resolveVarsityGamesFilter(availability, noEndOnUntil, false).available).toBe(true);
  expect(resolveVarsityGamesFilter(availability, noEndOnUntil + 1000, false).available).toBe(false);
});

test("campus season visibility follows inclusive school-local dates and supports separate windows", () => {
  const visible = (now: string) => resolveCampusSeasonFilters(campusSchool, Date.parse(now), "en", [], NO_FEED_EVENTS).options.map(option => option.id);
  expect(visible("2026-09-28T03:59:59Z")).toEqual([]);
  expect(visible("2026-09-28T04:00:00Z")).toEqual(["homecoming", "thanksgiving"]);
  expect(visible("2026-09-30T03:59:59Z")).toEqual(["homecoming", "thanksgiving"]);
  expect(visible("2026-09-30T04:00:00Z")).toEqual([]);
  expect(visible("2026-12-01T04:59:59Z")).toEqual([]);
  expect(visible("2026-12-01T05:00:00Z")).toEqual(["winter_holidays"]);
  expect(resolveCampusSeasonFilters({ ...campusSchool, slug: "ualberta", timezone: "America/Edmonton" }, Date.parse("2026-09-28T04:00:00Z"), "en", [], NO_FEED_EVENTS).options).toEqual([]);
});

test("campus season labels use the current language, its base language, then English", () => {
  const now = Date.parse("2026-09-28T12:00:00Z");
  expect(resolveCampusSeasonFilters(campusSchool, now, "fr-CA", [], NO_FEED_EVENTS).options.map(option => option.label)).toEqual(["Retrouvailles", "Thanksgiving"]);
  expect(resolveCampusSeasonFilters(campusSchool, now, "de", [], NO_FEED_EVENTS).options.map(option => option.label)).toEqual(["HOCO", "Thanksgiving"]);
});

test("season selections normalize once and survive filter handoff and Clear all", () => {
  const normalized = normalizeFilterState({ campusSeasonIds: [" homecoming ", "", "homecoming", null, 42], sortOrder: "desc" });
  expect(normalized.campusSeasonIds).toEqual(["homecoming"]);
  useSearchStore.getState().setFilterState(normalized);
  const handoff = storeStatesToFilterState(useSearchStore.getState());
  expect(normalizeFilterState(JSON.parse(JSON.stringify(handoff))).campusSeasonIds).toEqual(["homecoming"]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);
  useSearchStore.getState().setFilterState(clearNarrowingFilterState(handoff));
  expect(useSearchStore.getState().campusSeasonIds).toEqual([]);
  expect(useSearchStore.getState().sortOrder).toBe("desc");
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
});

test("season filters OR their metadata IDs and intersect existing discovery filters", () => {
  const seasonalEvents = [
    { id: 1, campus_season_ids: ["homecoming"], employers_on_campus: true },
    { id: 2, campus_season_ids: ["holidays"], employers_on_campus: false },
    { id: 3, campus_season_ids: null, employers_on_campus: true },
    { id: 4, employers_on_campus: true },
    { id: 5, campus_season_ids: [], employers_on_campus: true },
  ].map(item => ({ ...events[0], ...item, occurrences: [{ dtstart_utc: "2026-09-28T16:00:00Z", dtend_utc: null }] }) as Event);
  const results = () => filterEvents(seasonalEvents, { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: resolveCampusSeasonFilters(campusSchool, Date.parse("2026-09-28T12:00:00Z"), "en", [], NO_FEED_EVENTS).options }, () => campusSchool.timezone).map(item => item.id);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, campusSeasonIds: ["homecoming", "thanksgiving"] });
  expect(results()).toEqual([1, 2]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(2);
  useSearchStore.getState().setFilterState({ ...storeStatesToFilterState(useSearchStore.getState()), employersOnCampus: true });
  expect(results()).toEqual([1]);
});

test("expired and other-school selections stop narrowing results, counts, and telemetry before stored cleanup", () => {
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, campusSeasonIds: ["homecoming", "other-school-hoco"] });
  const submitted = useSearchStore.getState();
  const beforeExpiry = `${submitted.queryRevision}:${JSON.stringify(storeStatesToFilterState(submitted))}`;
  const expired = resolveCampusSeasonFilters(campusSchool, Date.parse("2026-10-01T12:00:00Z"), "en", useSearchStore.getState().campusSeasonIds, NO_FEED_EVENTS);
  expect(expired.ready).toBe(true);
  expect(expired.selectedIds).toEqual([]);
  const effective = { ...useSearchStore.getState(), campusSeasonIds: expired.selectedIds };
  expect(filterEvents(events, { ...effective, goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => campusSchool.timezone)).toHaveLength(events.length);
  expect(getFilterCounts(effective)).toBe(0);
  expect(storeStatesToFilterState(effective).campusSeasonIds).toEqual([]);
  const expiredQuery = `${effective.queryRevision}:${JSON.stringify(storeStatesToFilterState(effective))}`;
  expect(expiredQuery).not.toBe(beforeExpiry);
  useSearchStore.getState().setFilterState(storeStatesToFilterState(effective), "normalization");
  const cleaned = useSearchStore.getState();
  expect(cleaned.campusSeasonIds).toEqual([]);
  expect(`${cleaned.queryRevision}:${JSON.stringify(storeStatesToFilterState(cleaned))}`).toBe(expiredQuery);
  expect(resolveCampusSeasonFilters(campusSchool, Date.parse("2026-09-28T12:00:00Z"), "en", useSearchStore.getState().campusSeasonIds, NO_FEED_EVENTS).selectedIds).toEqual([]);
  // An intentional repeated user query still gets its own revision.
  cleaned.setFilterState(storeStatesToFilterState(cleaned));
  expect(useSearchStore.getState().queryRevision).toBe(cleaned.queryRevision + 1);
});

test("unavailable school configuration or the initial hydration clock never authorizes clearing stored selections", () => {
  const selected = ["homecoming"];
  expect(resolveCampusSeasonFilters(campusSchool, null, "en", selected, NO_FEED_EVENTS)).toEqual({ ready: false, options: [], selectedIds: [] });
  expect(resolveCampusSeasonFilters(undefined, Date.now(), "en", selected, NO_FEED_EVENTS)).toEqual({ ready: false, options: [], selectedIds: [] });
  expect(selected).toEqual(["homecoming"]);
});

test("older school snapshots without season configuration preserve staged selections while explicit empty configuration clears them", () => {
  const oldSnapshot = { ...campusSchool };
  delete oldSnapshot.event_seasons;
  const selected = ["homecoming"];
  const now = Date.parse("2026-09-28T12:00:00Z");
  expect(resolveCampusSeasonFilters(oldSnapshot, now, "en", selected, NO_FEED_EVENTS)).toEqual({ ready: false, options: [], selectedIds: [] });
  expect(resolveCampusSeasonFilters({ ...campusSchool, event_seasons: [] }, now, "en", selected, NO_FEED_EVENTS)).toEqual({ ready: true, options: [], selectedIds: [] });
  expect(selected).toEqual(["homecoming"]);
});

test("school transitions clear seasonal selections even when the next school offers the same ID", () => {
  useEventsStore.getState().setSchoolFilter("uwaterloo");
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, campusSeasonIds: ["homecoming"], employersOnCampus: true });
  useEventsStore.getState().setSchoolFilter(" UWATERLOO ");
  expect(useSearchStore.getState().campusSeasonIds).toEqual(["homecoming"]);
  useEventsStore.getState().setSchoolFilter("uwo");
  expect(useSearchStore.getState().campusSeasonIds).toEqual([]);
  expect(useSearchStore.getState().employersOnCampus).toBe(true);
  const nextSchool = { ...campusSchool, slug: "uwo" };
  const next = resolveCampusSeasonFilters(nextSchool, Date.parse("2026-09-28T12:00:00Z"), "en", useSearchStore.getState().campusSeasonIds, NO_FEED_EVENTS);
  expect(next.options.map(option => option.id)).toContain("homecoming");
  expect(next.selectedIds).toEqual([]);
  // A QR handoff is applied after the navigation owner selects its school.
  useSearchStore.getState().setFilterState(normalizeFilterState({ campusSeasonIds: ["homecoming"] }));
  useEventsStore.getState().setSchoolFilter("uwo");
  expect(useSearchStore.getState().campusSeasonIds).toEqual(["homecoming"]);
});


test("named holiday filters require classified occurrences within that school's inclusive window", () => {
  const seasonalEvents = [
    { id: 1, start: "2026-09-28T03:59:59Z", end: null },
    { id: 2, start: "2026-09-28T04:00:00Z", end: null },
    { id: 3, start: "2026-09-30T03:59:59Z", end: null },
    { id: 4, start: "2026-09-30T04:00:00Z", end: null },
    { id: 5, start: "2026-12-15T16:00:00Z", end: null },
    { id: 6, start: "2026-09-28T03:00:00Z", end: "2026-09-28T05:00:00Z" },
  ].map(item => ({ ...events[0], id: item.id, campus_season_ids: ["holidays"], occurrences: [{ dtstart_utc: item.start, dtend_utc: item.end }] }) as Event);
  seasonalEvents.push({ ...seasonalEvents[1], id: 7, campus_season_ids: [] });
  const results = (now: string, selection: string) => {
    const seasons = resolveCampusSeasonFilters(campusSchool, Date.parse(now), "en", [selection], NO_FEED_EVENTS);
    return filterEvents(seasonalEvents, {
      ...useSearchStore.getState(), goingEventIds: [], campusSeasonIds: seasons.selectedIds, campusSeasonOptions: seasons.options,
    }, () => campusSchool.timezone).map(event => event.id);
  };
  expect(results("2026-09-28T12:00:00Z", "thanksgiving")).toEqual([2, 3, 6]);
  expect(results("2026-12-01T12:00:00Z", "winter_holidays")).toEqual([5]);
});


test("named seasonal filters carry only matching sessions into cards and date sections", () => {
  const seasons = resolveCampusSeasonFilters(campusSchool, Date.parse("2026-09-28T12:00:00Z"), "en", ["thanksgiving"], NO_FEED_EVENTS);
  const recurring = {
    ...events[0], campus_season_ids: ["holidays"], occurrences: [
      { dtstart_utc: "2026-09-27T16:00:00Z", dtend_utc: null },
      { dtstart_utc: "2026-09-28T16:00:00Z", dtend_utc: null },
      { dtstart_utc: "2026-12-01T16:00:00Z", dtend_utc: null },
    ],
  } as Event;
  const result = filterEvents([recurring], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonIds: seasons.selectedIds, campusSeasonOptions: seasons.options,
  }, () => campusSchool.timezone);
  expect(result).toHaveLength(1);
  expect(result[0].occurrences).toEqual([recurring.occurrences[1]]);
  expect(recurring.occurrences).toHaveLength(3);
});


test("a later holiday occurrence cannot keep an expired selected-window occurrence in results", () => {
  Date.now = () => Date.parse("2026-10-12T16:00:00Z");
  const recurring = {
    ...events[0], campus_season_ids: ["holidays"], occurrences: [
      { dtstart_utc: "2026-10-01T16:00:00Z", dtend_utc: "2026-10-01T18:00:00Z" },
      { dtstart_utc: "2026-10-25T16:00:00Z", dtend_utc: "2026-10-25T18:00:00Z" },
    ],
  } as Event;
  const result = filterEvents([recurring], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonIds: ["thanksgiving"], campusSeasonOptions: [{
      id: "thanksgiving", classificationId: "holidays", label: "Thanksgiving",
      windows: [{ start_date: "2026-09-28", end_date: "2026-10-14" }],
    }],
  }, () => campusSchool.timezone);
  expect(result).toEqual([]);
});


test("empty seasonal filters wait for the complete feed and hide options with no upcoming school matches", () => {
  const school = { ...campusSchool, event_seasons: [{
    id: "exam_destress", classification_id: "exam_destress", labels: { en: "Exam de-stress" },
    display_windows: [{ start_date: "2026-09-01", end_date: "2026-11-01" }],
  }] } as SchoolSummary;
  const now = Date.parse("2026-09-30T12:00:00Z");
  expect(resolveCampusSeasonFilters(school, now, "en", ["exam_destress"], null).ready).toBe(false);
  const empty = resolveCampusSeasonFilters(school, now, "en", ["exam_destress"], NO_FEED_EVENTS);
  expect(empty.options).toEqual([]);
  expect(empty.selectedIds).toEqual([]);
  const matching = { ...events[0], school: school.slug, campus_season_ids: ["exam_destress"], occurrences: [{ dtstart_utc: "2026-10-01T18:00:00Z" }] } as Event;
  expect(resolveCampusSeasonFilters(school, now, "en", [], feedFilterAvailability([matching], school.slug)).options).toHaveLength(1);
  expect(resolveCampusSeasonFilters(school, now, "en", [], feedFilterAvailability([{ ...matching, cancelled: true }], school.slug)).options).toEqual([]);
});


test("Competitions and Featured intersect, survive handoff, and clear together", () => {
  const candidates = [
    { ...events[0], id: 90, competition: true, featured: true },
    { ...events[0], id: 91, competition: true, featured: false },
    { ...events[0], id: 92, competition: null, featured: true },
    { ...events[0], id: 93, competition: true, featured: false },
    { ...events[0], id: 94, competition: true, featured: false },
  ];
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, competitions: true, featured: true });
  const state = useSearchStore.getState();
  const options = { ...state, goingEventIds: [], campusSeasonOptions: [], nonClubs: null };
  expect(filterEvents(candidates, options, () => "America/Toronto", {}).map(event => event.id)).toEqual([90]);
  expect(getFilterCounts(state)).toBe(2);
  const handoff = storeStatesToFilterState(state);
  expect(normalizeFilterState(handoff)).toMatchObject({ competitions: true, featured: true });
  expect(getEventQuickFilters().map(filter => filter.id)).toEqual(expect.arrayContaining(["competitions", "featured"]));
  useSearchStore.getState().resetFilters();
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
});

test("cohost names and Instagram handles match cached event search and club filters", () => {
  const shared = { ...events[0], cohosts: [{ id: 9, club_name: "Campus Makers", ig: "campusmakers" }] };
  const options = { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null };
  expect(filterEvents([shared], { ...options, searchQuery: "@campusmakers" }, () => "America/Toronto", {})).toHaveLength(1);
  expect(filterEvents([shared], { ...options, selectedClubs: ["Campus Makers"] }, () => "America/Toronto", {})).toHaveLength(1);
});

test("a company named on the poster alone finds its event, by its own name and not by two names run together", () => {
  const event = { ...events[0], title: "Networking Night", description: null, companies: ["Goldman Sachs", "J.P. Morgan", "Barclays"] };
  const found = (searchQuery: string) => filterEvents([event], { ...useSearchStore.getState(), searchQuery, goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto", {}).length === 1;
  for (const query of ["barclays", "Barclays networking", "goldman", "goldmansachs", "jp morgan"]) expect(found(query), query).toBe(true);
  for (const query of ["oldman sachs", "sachsjp", "rgan barclays"]) expect(found(query), query).toBe(false);
});

test("typing a club's name finds its events, whatever their titles say", () => {
  const event = { ...events[0], title: "Medical School Info Night", description: null, club: "UW Pre-Medical Society", cohosts: [] };
  const found = (searchQuery: string) => filterEvents([event], { ...useSearchStore.getState(), searchQuery, goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto", {}).length === 1;
  for (const query of ["pre-med club", "Pre-Med", "premed", "pre med", "info pre-med", "PRÉ-MEDICAL society", "medical school"]) {
    expect(found(query), query).toBe(true);
  }
  for (const query of ["pre-law club", "med dance", "@"]) expect(found(query), query).toBe(false);
});

test("the club filter lists the clubs of the events still on, most events first, and takes events by any chosen one", () => {
  const by = (id: number, club: string, cohosts: string[] = []) => ({ ...events[0], id, club, cohosts: cohosts.map((club_name, index) => ({ id: id * 10 + index, club_name, ig: null })) });
  const list = [by(1, "Chess Club"), by(2, "Chess Club", ["Go Club"]), by(3, "Go Club"), by(4, "chess club"), by(5, "Dance Club", ["Dance Club"])] as unknown as typeof events;
  expect(buildClubOptions(list, null, []).map(({ value, count }) => [value, count])).toEqual([["Chess Club", 3], ["Go Club", 2], ["Dance Club", 1]]);
  // A chosen club with no event left stays, so it can be unchecked.
  expect(buildClubOptions(list, null, ["Film Club"]).at(-1)).toMatchObject({ value: "Film Club", count: 0 });
  const chosen = (selectedClubs: string[]) => filterEvents(list, { ...useSearchStore.getState(), selectedClubs, startFrom: "", goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto", {}).map(item => item.id).sort();
  expect(chosen(["Go Club"])).toEqual([2, 3]);
  expect(chosen(["Go Club", "Dance Club"])).toEqual([2, 3, 5]);
});


test("Featured reads publication metadata from the cached feed and clears without another fetch", () => {
  const cached = [
    { ...events[0], id: 100, featured: false },
    { ...events[0], id: 101, featured: false },
    { ...events[0], id: 102, featured: true },
  ];
  const options = { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null };
  expect(filterEvents(cached, { ...options, featured: true }, () => "America/Toronto", {}).map(event => event.id)).toEqual([102]);
  expect(filterEvents(cached, { ...options, featured: false }, () => "America/Toronto", {}).map(event => event.id)).toEqual([100, 101, 102]);
  const refreshed = cached.map(event => ({ ...event, featured: false }));
  expect(filterEvents(refreshed, { ...options, featured: true }, () => "America/Toronto", {}).map(event => event.id)).toEqual([]);
});


test("the host choice lists clubs' events, everyone's or the institution's, and only a reader trying campus events out has it", () => {
  const hosted = [
    { ...events[0], id: 301, club_id: 7, sports_game: true },
    { ...events[0], id: 302, club_id: 8 },
    { ...events[0], id: 303, club_id: null },
    // A club runs it with the campus, so it is the club's event.
    { ...events[0], id: 304, club_id: 7, cohosts: [{ id: 9, club_name: "Chess Club", logo_url: null }] },
    { ...events[0], id: 305, club_id: 6 },
  ] as Event[];
  const hosts: NonClubHosts = { campus: new Set([7, 6]), preview: [] };
  const ids = (hostScope: EventHostScope, options: { nonClubs?: NonClubHosts | null; sportsGame?: boolean } = {}) => filterEvents(hosted, {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], hostScope, nonClubs: hosts, ...options,
  }, () => "America/Toronto").map(event => event.id);
  expect(ids("clubs")).toEqual([302, 303, 304]);
  expect(ids("all")).toEqual([301, 302, 303, 304, 305]);
  expect(ids("institutional")).toEqual([301, 305]);
  // The choice is obeyed whatever chip is on: a game the campus runs alone is never listed as a club's.
  expect(ids("clubs", { sportsGame: true })).toEqual([]);
  expect(ids("institutional", { sportsGame: true })).toEqual([301]);
  // Every other reader sees every host as a club, so the choice keeps everything.
  expect(ids("clubs", { nonClubs: null })).toEqual([301, 302, 303, 304, 305]);
  expect(getEventQuickFilters({ profileCompleted: true, sportsGameAvailable: true }).map(filter => filter.id)).not.toContain("hostScope");
  expect(getEventQuickFilters({ hostScopeAvailable: true }).map(filter => filter.id).slice(0, 3)).toEqual(["date", "location", "hostScope"]);
  expect(EVENT_HOST_SCOPES).toEqual(["clubs", "all", "institutional"]);
});

test("the New filter keeps what clubs posted in the last 24 hours, and nothing with no known post time", () => {
  const hoursAgo = (hours: number) => new Date(Date.now() - hours * 3_600_000).toISOString();
  const listed = ([[401, 23], [402, 25], [403, null]] as const).map(([id, hours]) =>
    ({ ...events[0], id, added_at: hoursAgo(1), announced_at: hours === null ? null : hoursAgo(hours) }) as Event);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, addedSince: newlyAddedSince(new Date(Date.now())) });
  const shown = filterEvents(listed, { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto");
  expect(shown.map(event => event.id)).toEqual([401]);
});

test("a morning email's link lists exactly the events it named, new or not and whoever hosts them, until it is cleared", () => {
  const listed = [
    { ...events[0], id: 501, club_id: 7, announced_at: null },
    { ...events[0], id: 502, club_id: 8, announced_at: new Date(Date.now() - 40 * 3_600_000).toISOString() },
    { ...events[0], id: 503, club_id: 8, announced_at: new Date(Date.now()).toISOString() },
  ] as Event[];
  const shown = () => filterEvents(listed, {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: { campus: new Set([7]), preview: [] },
  }, () => "America/Toronto").map(event => event.id);
  // The link's own reading of `?emailed=501,502`; anything that is not an event's id is dropped.
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, emailedEventIds: "501,502,502,x,,-3".split(",").map(Number) });
  expect(useSearchStore.getState().emailedEventIds).toEqual([501, 502]);
  expect(shown()).toEqual([501, 502]);
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(true);
  // Its chip leads the row while it is on.
  expect(getEventQuickFilters({ emailedEventsListed: true }).map(filter => filter.id)[0]).toBe("emailed");
  expect(getEventQuickFilters().map(filter => filter.id)).not.toContain("emailed");
  expect(clearNarrowingFilterState(storeStatesToFilterState(useSearchStore.getState()))).toEqual(EMPTY_FILTER_STATE);
});

test("the host choice starts at Clubs only, narrows nothing by itself, and outlives clearing the filters but not a reset", () => {
  expect(EMPTY_FILTER_STATE.hostScope).toBe("clubs");
  expect(normalizeFilterState({}).hostScope).toBe("clubs");
  expect(normalizeFilterState({ hostScope: "everyone" }).hostScope).toBe("clubs");
  expect(normalizeFilterState({ hostScope: "institutional" }).hostScope).toBe("institutional");
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hostScope: "all", featured: true });
  expect(getFilterCounts(useSearchStore.getState())).toBe(1);
  expect(clearNarrowingFilterState(storeStatesToFilterState(useSearchStore.getState()))).toEqual({ ...EMPTY_FILTER_STATE, hostScope: "all" });
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hostScope: "all" });
  // With nothing else picked no filter is on, so each day's campus events still fold; Reset is offered.
  expect(getFilterCounts(useSearchStore.getState())).toBe(0);
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(true);
  useSearchStore.getState().setFilterState(EMPTY_FILTER_STATE);
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(false);
});

test("shared quick-filter order puts the day and places first, then Going, Free food, Competitions, Featured, New, Networking events, Registration required and the rest", () => {
  expect(getEventQuickFilters({ profileCompleted: true, sportsGameAvailable: true }).map(filter => filter.id)).toEqual([
    "date",
    "location",
    "going",
    "freeFoodOnCampus",
    "competitions",
    "featured",
    "new",
    "employersOnCampus",
    "registration",
    "campusSeasons",
    "recurring",
    "sportsGame",
    "examDestress",
    "minGoing",
    "price",
    "hasFood",
  ]);
  expect(getEventQuickFilters().map(filter => filter.id).slice(0, 8))
    .toEqual(["date", "location", "freeFoodOnCampus", "competitions", "featured", "new", "employersOnCampus", "registration"]);
});


/** Evaluates a search hook with React stubbed out, so each call is a render of the page; `modules` are what it imports. */
function loadHook<Module>(path: string, modules: Record<string, unknown>): Module {
  const { outputText } = ts.transpileModule(readFileSync(new URL(path, import.meta.url), "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  });
  const hook = { exports: {} as Module };
  runInNewContext(outputText, {
    exports: hook.exports,
    require: (id: string) => {
      if (id === "react") return {
        useCallback: (callback: unknown) => callback,
        useMemo: (make: () => unknown) => make(),
        useEffect: (effect: () => void) => effect(),
        startTransition: (callback: () => void) => callback(),
      };
      if (id in modules) return modules[id];
      throw new Error(`Unexpected module: ${id}`);
    },
  });
  return hook.exports;
}

/** The filter row's state and setters over the real store; `hostScope` stands in for a setting of the host rules. */
function loadFilterState(hostScope: typeof resolveHostScope = resolveHostScope) {
  return loadHook<typeof import("../src/features/search/hooks/useFilterState")>("../src/features/search/hooks/useFilterState.ts", {
    "zustand/react/shallow": { useShallow: (selector: unknown) => selector },
    "@/features/clubs/lib/nonClubHosts": { resolveHostScope: hostScope },
    "@/features/search/api/filterService": { storeStatesToFilterState, clearNarrowingFilterState },
    "@/features/search/store/search.store": {
      eventFiltersChanged,
      useSearchStore: Object.assign((selector: (state: ReturnType<typeof useSearchStore.getState>) => unknown) => selector(useSearchStore.getState()), { getState: useSearchStore.getState }),
    },
  }).useFilterState;
}

/** 7 is the varsity teams' athletics office and 6 another office; every other host is a club. */
const CAMPUS_HOSTS: NonClubHosts = { campus: new Set([7, 6]), preview: [] };
// At a school with no building table, which lists its places as their own text.
const HOSTED_EVENTS = [
  { id: 601, club_id: 7, sports_game: true, location: "PAC" },
  // A club runs this game with the campus, so it is the club's.
  { id: 602, club_id: 7, cohosts: [{ id: 9, club_name: "Hockey Fans Club", logo_url: null }], sports_game: true, location: "CIF Arena" },
  { id: 603, club_id: 8, sports_game: false, location: "SLC" },
  { id: 604, club_id: 7, sports_game: false, location: "Needles Hall" },
  { id: 605, club_id: 6, sports_game: false, location: "SLC" },
].map(event => ({ ...upcomingVarsityGame, school: "testu", food: [], price: 0, ...event }) as Event);

/** What the events page takes from `useSearch` for a reader who sees `CAMPUS_HOSTS` as no clubs. */
function loadEventsPage(listed: Event[]) {
  const { useSearch } = loadHook<typeof import("../src/features/search/hooks/useSearch")>("../src/features/search/hooks/useSearch.tsx", {
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) },
    "@/features/search/hooks/useFilterState": { useFilterState: loadFilterState() },
    "@/features/search/api/searchService": { buildClubOptions, buildLocationOptions, filterEvents, isInHostChoice, sortEvents },
    "@/features/search/api/filterService": { resolveCampusSeasonFilters, resolveVarsityGamesFilter },
    "@/features/clubs/hooks/useNonClubHosts": { useNonClubHosts: () => CAMPUS_HOSTS },
    "@/features/clubs/lib/nonClubHosts": { resolveHostScope },
    "@/shared/utils/filter": { getFilterCounts },
    "@/shared/utils/event": { translateCategory: (category: string) => category },
    "@/shared/constants/eventFilters": { availableDays: [], getEventFilterCategories },
    "@/shared/hooks/useAppConstants": { useAppConstants: () => ({ event_categories: [] }) },
    "@/shared/hooks/usePageClock": { usePageClock: () => Date.now },
    "@/shared/hooks/useSchoolDirectory": { useSchoolDirectory: () => ({ getSchoolTimezone: () => "America/Toronto", schoolBySlug: new Map() }) },
  });
  return () => {
    const filters = useSearch({
      events: listed, availability: feedFilterAvailability(listed, "testu"), goingEventIds: [], goingCounts: null,
      school: "testu", currentTimeMs: Date.now(),
    });
    return {
      filters,
      hostScope: filters.hostScope,
      ids: filters.filteredEvents.map(event => event.id).sort(),
      places: Object.fromEntries(filters.locationOptions.map(option => [option.label, option.count])),
    };
  };
}

const CLUBS_ONLY = { hostScope: "clubs", ids: [602, 603], places: { "CIF Arena": 1, SLC: 1 } };
const EVERY_PLACE = { PAC: 1, "CIF Arena": 1, SLC: 2, "Needles Hall": 1 };

test("on Clubs only the varsity games chip lists the games under Clubs and university, and the reader's own choice is back when it goes off", () => {
  const page = loadEventsPage(HOSTED_EVENTS);
  // Chip off, no game the campus runs alone is listed, nor its place offered.
  expect(page()).toMatchObject(CLUBS_ONLY);
  expect(page().places).toEqual(CLUBS_ONLY.places);
  expect(page().filters.sportsGameAvailable).toBe(true);

  page().filters.setSportsGame(true);
  expect(page()).toMatchObject({ hostScope: "all", ids: [601, 602] });
  // The places count what the host choice on screen lists.
  expect(page().places).toEqual(EVERY_PLACE);
  expect(page().filters.filterCount).toBe(1);
  // Only shown: the reader's choice, which the clubs page shares and a reload brings back, is as it was.
  expect(useSearchStore.getState()).toMatchObject({ hostScope: "clubs", sportsGame: true });

  page().filters.setSportsGame(false);
  expect(page()).toMatchObject(CLUBS_ONLY);
  expect(page().filters.canReset).toBe(false);
});

test("choosing Clubs only turns the varsity games chip off, and the other choices keep it", () => {
  const page = loadEventsPage(HOSTED_EVENTS);
  page().filters.setSportsGame(true);
  page().filters.setHostScope("clubs");
  expect(page()).toMatchObject(CLUBS_ONLY);
  expect(useSearchStore.getState()).toMatchObject({ hostScope: "clubs", sportsGame: false });

  // University only lists the games no club runs, chip on or off.
  page().filters.setSportsGame(true);
  page().filters.setHostScope("institutional");
  expect(page()).toMatchObject({ hostScope: "institutional", ids: [601] });
  expect(page().places).toEqual({ PAC: 1, SLC: 1, "Needles Hall": 1 });
  page().filters.setSportsGame(false);
  expect(page()).toMatchObject({ hostScope: "institutional", ids: [601, 604, 605] });

  page().filters.setSportsGame(true);
  page().filters.setHostScope("all");
  expect(page()).toMatchObject({ hostScope: "all", ids: [601, 602] });
  page().filters.setSportsGame(false);
  expect(page()).toMatchObject({ hostScope: "all", ids: [601, 602, 603, 604, 605] });

  // Where a setting lists the games under Clubs only too, choosing it has no reason to drop them.
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, hostScope: "all", sportsGame: true });
  loadFilterState((chosen, varsityGames) => resolveHostScope(chosen, varsityGames, true))().setHostScope("clubs");
  expect(useSearchStore.getState()).toMatchObject({ hostScope: "clubs", sportsGame: true });
});

test("filters saved with the varsity games chip on and Clubs only open on the games, or on Clubs only once no game is left", () => {
  const saved = JSON.parse(JSON.stringify({ ...EMPTY_FILTER_STATE, hostScope: "clubs", sportsGame: true }));
  useSearchStore.getState().setFilterState(normalizeFilterState(saved), "normalization");
  const { filters, ...shown } = loadEventsPage(HOSTED_EVENTS)();
  expect(shown).toMatchObject({ hostScope: "all", ids: [601, 602] });
  // Not the default list, so the server's first screen of it never stands in for this one.
  expect(isSameFilterState(storeStatesToFilterState(filters), EMPTY_FILTER_STATE)).toBe(false);

  const gamesOver = loadEventsPage(HOSTED_EVENTS.filter(event => !event.sports_game));
  expect(gamesOver()).toMatchObject({ hostScope: "clubs", ids: [603] });
  expect(isSameFilterState(storeStatesToFilterState(gamesOver().filters), EMPTY_FILTER_STATE)).toBe(true);
  expect(useSearchStore.getState()).toMatchObject({ hostScope: "clubs", sportsGame: false });
});

test("Free food matches the free_food_on_campus flag, apart from Food and price, and survives a QR handoff", () => {
  const candidates = [
    { ...events[0], id: 201, free_food_on_campus: true, price: 0 },
    { ...events[0], id: 202, free_food_on_campus: true, price: null, food: [] },
    { ...events[0], id: 203, free_food_on_campus: false, price: 0 },
    { ...events[0], id: 204, free_food_on_campus: null, price: null },
    { ...events[0], id: 205, price: 0 },
  ] as Event[];
  const results = () => filterEvents(candidates, { ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null }, () => "America/Toronto").map(event => event.id);
  const useFilterState = loadFilterState();
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, minPrice: "10", employersOnCampus: true });
  const beforeRevision = useSearchStore.getState().queryRevision;
  useFilterState().setFreeFood(true);
  expect(useSearchStore.getState().queryRevision).toBe(beforeRevision + 1);
  // The chip leaves Food and the price filters alone.
  expect(useSearchStore.getState()).toMatchObject({ freeFoodOnCampus: true, hasFoodFilter: false, minPrice: "10", maxPrice: "", employersOnCampus: true });
  expect(useFilterState().freeFood).toBe(true);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, freeFoodOnCampus: true });
  expect(results()).toEqual([201, 202]);
  const handoff = storeStatesToFilterState(useSearchStore.getState());
  expect(handoff).toMatchObject({ freeFoodOnCampus: true, hasFood: false, maxPrice: "" });
  expect(normalizeFilterState(JSON.parse(JSON.stringify(handoff)))).toMatchObject({ freeFoodOnCampus: true });
  expect(normalizeFilterState({ freeFoodOnCampus: "true" })).toMatchObject({ freeFoodOnCampus: false });
  useFilterState().setFreeFood(false);
  expect(useSearchStore.getState()).toMatchObject({ freeFoodOnCampus: false });
  expect(useFilterState().freeFood).toBe(false);
  expect(results()).toHaveLength(candidates.length);
});
