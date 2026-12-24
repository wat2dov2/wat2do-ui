import { expect, test } from "@playwright/test";
import type { Event } from "../src/shared/types";
import { buildEventHighlights, withoutNonClubEvents } from "../src/features/events/lib/eventHighlights";
import { controlBox } from "../src/shared/config/controlBox";
import { isNetworkingEvent } from "../src/shared/utils/event";

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const NOW_MS = Date.UTC(2026, 10, 8, 16);
const { featuredCount, featuredWindowMs, rowCardCount } = controlBox.eventDiscovery.highlights;

function event(id: number, startsInHours: number, overrides: Partial<Event> = {}): Event {
  const startMs = NOW_MS + startsInHours * HOUR_MS;
  return {
    id, title: `Event ${id}`, school: "uwaterloo", club: `Club ${id}`, club_id: id,
    added_at: new Date(NOW_MS - DAY_MS).toISOString(),
    announced_at: new Date(NOW_MS - DAY_MS).toISOString(),
    occurrences: [{ id: id * 10, event_id: id, dtstart_utc: new Date(startMs).toISOString(), dtend_utc: new Date(startMs + HOUR_MS).toISOString() }],
    category: "Arts & Culture", price: 0, food: [], registration: false, campus_season_ids: [],
    source_image_url: `https://media.wat2do.io/event-images/${id}.jpg`,
    featured: false, cancelled: false, is_directory_event: false, cohosts: [],
    // Drawn, as the API's title worker draws every event the featured row may hold.
    title_svg: `<svg viewBox="0 0 400 80"><text x="200" y="60">EVENT ${id}</text></svg>`,
    ...overrides,
  } as Event;
}

/** Weekly sessions over a month, the feed's Recurring filter's kind of series. */
function weekly(id: number, overrides: Partial<Event> = {}): Event {
  const base = event(id, 2, overrides);
  return {
    ...base,
    occurrences: [0, 1, 2, 3].map(week => {
      const startMs = NOW_MS + 2 * HOUR_MS + week * 7 * DAY_MS;
      return { id: id * 10 + week, event_id: id, dtstart_utc: new Date(startMs).toISOString(), dtend_utc: new Date(startMs + HOUR_MS).toISOString() };
    }),
  };
}

const featuredIds = (events: Event[]) => buildEventHighlights(events, NOW_MS).featured.map(item => item.id);

test("networking means employers on campus or a Business event, the landing page's rule", () => {
  expect(isNetworkingEvent({ employers_on_campus: true, category: "Arts & Culture" })).toBe(true);
  expect(isNetworkingEvent({ employers_on_campus: false, category: "Business" })).toBe(true);
  expect(isNetworkingEvent({ employers_on_campus: null, category: "Business" })).toBe(true);
  expect(isNetworkingEvent({ employers_on_campus: false, category: "Games & Recreation" })).toBe(false);
  expect(isNetworkingEvent({ employers_on_campus: null, category: null })).toBe(false);
});

test("the featured row leads with every event Wat2Do featured, soonest first, then tops up by employer, competition, varsity and co-hosted events", () => {
  const events = [
    event(1, 3),
    event(2, 4, { competition: true }),
    event(3, 5, { featured: true }),
    event(4, 6, { employers_on_campus: true }),
    event(5, 7, { featured: true, employers_on_campus: true }),
    event(6, 8, { cohosts: [{ id: 60, club_name: "A" }, { id: 61, club_name: "B" }, { id: 62, club_name: "C" }] } as Partial<Event>),
    event(7, 9, { sports_game: true }),
  ];
  // 3 and 5 were featured by Wat2Do, so they lead, the sooner first. The rest top
  // the row up: 4 and 6 (two co-hosts count, a third does not) score 2, the sooner
  // first; then 2 and 7 score 1, the sooner first; then plain 1.
  expect(featuredCount).toBe(8);
  expect(featuredIds(events)).toEqual([3, 5, 4, 6, 2, 7, 1]);
});

test("verified clubs' featured events lead the row, then the other featured events, each soonest first, then the top-ups", () => {
  const events = [
    event(1, 2, { featured: true }),
    event(2, 3, { employers_on_campus: true }),
    event(3, 4, { featured: true, verified: true }),
    event(4, 5, { featured: true }),
    event(5, 6, { featured: true, verified: true }),
    // A verified club's event Wat2Do did not feature only tops the row up.
    event(6, 1, { verified: true }),
  ];
  expect(featuredIds(events)).toEqual([3, 5, 1, 4, 2, 6]);
});

test("ties go to the sooner event, and plain events fill the row when few stand out", () => {
  const events = [event(1, 30), event(2, 10), event(3, 20, { featured: true })];
  expect(featuredIds(events)).toEqual([3, 2, 1]);
});

test("every event Wat2Do featured is in the row, past the row's usual length, the window, a club's one place and a weekly series", () => {
  const many = Array.from({ length: featuredCount + 3 }, (_, index) => event(100 + index, index + 1, { featured: true, club_id: 1, club: "Chess Club" }));
  expect(featuredIds([...many, event(1, 2)])).toEqual(many.map(item => item.id));
  const windowHours = featuredWindowMs / HOUR_MS;
  expect(featuredIds([event(1, windowHours + 24, { featured: true }), weekly(2, { featured: true })])).toEqual([2, 1]);
});

test("the featured row leaves out what ended, was cancelled or has no poster, and tops up only with soon one-off events", () => {
  const windowHours = featuredWindowMs / HOUR_MS;
  const events = [
    event(1, -3, { featured: true }),
    event(2, 5, { featured: true, cancelled: true }),
    event(3, windowHours + 1, { featured: true }),
    event(4, 5, { featured: true, source_image_url: null }),
    weekly(5, { featured: true }),
    event(6, windowHours - 1),
    event(7, -0.5),
    event(8, windowHours + 1),
    weekly(9),
  ];
  // 5 (a weekly series) and 3 (past the window) were featured by Wat2Do, so they
  // lead, the sooner first. Event 7 is on now, so it still counts and comes first
  // among the plain ones; 8 starts too late and 9 recurs, so neither tops the row up.
  expect(featuredIds(events)).toEqual([5, 3, 7, 6]);
});

test("only events whose title is drawn join the featured row, featured or topping it up", () => {
  const events = [
    event(1, 2, { featured: true, title_svg: null }),
    event(2, 3, { featured: true }),
    event(3, 4, { employers_on_campus: true, title_svg: null }),
    // A drawing that spells some other lettering on the poster is no drawing of its title.
    event(4, 5, { competition: true, title_svg: "<svg viewBox=\"0 0 400 80\"><text>WEEK AHEAD</text></svg>" }),
    event(5, 6),
  ];
  expect(featuredIds(events)).toEqual([2, 5]);
});

test("a club appears in the featured row once, with its highest-ranked event", () => {
  const events = [
    event(1, 2, { club_id: 9, club: "Design Club" }),
    event(2, 3, { club_id: 9, club: "Design Club", featured: true }),
    event(3, 4),
  ];
  expect(featuredIds(events)).toEqual([2, 3]);
});

test("the rows hold what clubs just announced and the career, competition and food events, up to a row's length", () => {
  const announced = (hoursAgo: number) => new Date(NOW_MS - hoursAgo * HOUR_MS).toISOString();
  const events = [
    event(1, 50, { employers_on_campus: true, announced_at: announced(5), source_image_url: null }),
    event(2, 5, { employers_on_campus: true, competition: true, announced_at: announced(1), source_image_url: null }),
    event(3, 1, { free_food_on_campus: true, announced_at: announced(3), source_image_url: null }),
    // A Business event is not a career event unless it carries the flag, as the Networking events filter finds it.
    event(4, 20, { category: "Business", competition: true, announced_at: announced(2), source_image_url: null }),
    event(5, 2, { free_food_on_campus: true, employers_on_campus: false, announced_at: announced(4), source_image_url: null }),
    event(6, 3, { employers_on_campus: true, competition: true, free_food_on_campus: true, cancelled: true, announced_at: announced(0) }),
  ];
  const highlights = buildEventHighlights(events, NOW_MS);
  expect(highlights.career.map(item => item.id)).toEqual([2, 1]);
  expect(highlights.competition.map(item => item.id)).toEqual([2, 4]);
  expect(highlights.food.map(item => item.id)).toEqual([3, 5]);
  expect(highlights.fresh.map(item => item.id)).toEqual([2, 4, 3, 5, 1]);

  const many = Array.from({ length: rowCardCount + 5 }, (_, index) => event(100 + index, index + 1, { employers_on_campus: true, competition: true, free_food_on_campus: true }));
  const full = buildEventHighlights(many, NOW_MS);
  expect(full.career).toHaveLength(rowCardCount);
  expect(full.competition).toHaveLength(rowCardCount);
  expect(full.food).toHaveLength(rowCardCount);
});

test("each topic row leads with verified clubs' events, then the others, each soonest first", () => {
  const events = [
    event(1, 2, { competition: true }),
    event(2, 3, { competition: true, verified: true }),
    event(3, 4, { competition: true }),
    event(4, 5, { competition: true, verified: true }),
  ];
  expect(buildEventHighlights(events, NOW_MS).competition.map(item => item.id)).toEqual([2, 4, 1, 3]);
});

test("the new row leaves out what the featured row already shows", () => {
  const events = [event(1, 2, { featured: true }), event(2, 3, { source_image_url: null })];
  const highlights = buildEventHighlights(events, NOW_MS);
  expect(highlights.featured.map(item => item.id)).toEqual([1]);
  expect(highlights.fresh.map(item => item.id)).toEqual([2]);
});

test("the highlights are plain data, so the server can hand them to the page", () => {
  const highlights = buildEventHighlights([event(1, 2, { featured: true }), event(2, 3, { category: "Business" })], NOW_MS);
  expect(JSON.parse(JSON.stringify(highlights))).toEqual(highlights);
});

test("a reader trying campus events out gets featured and new rows of club events alone, and everyone else gets every event", () => {
  const events = [
    event(1, 3, { featured: true }),
    event(2, 4, { featured: true, sports_game: true }),
    event(3, 5, { featured: true }),
    event(4, 6, { source_image_url: null }),
    event(5, 7, { source_image_url: null }),
  ];
  // One is the campus's, the other the student union's.
  const campus = { campus: new Set([2]), studentGov: new Set([5]), preview: [] };
  const ids = (highlights: ReturnType<typeof buildEventHighlights>) => [highlights.featured, highlights.fresh].map(row => row.map(item => item.id));
  const everyone = buildEventHighlights(events, NOW_MS);
  expect(ids(everyone)).toEqual([[1, 2, 3], [5, 4]]);
  expect(ids(buildEventHighlights(events, NOW_MS, campus))).toEqual([[1, 3], [4]]);
  // The server's cut knows no reader, so the same events leave it in the browser.
  expect(ids(withoutNonClubEvents(everyone, campus))).toEqual([[1, 3], [4]]);
  expect(withoutNonClubEvents(everyone, null)).toBe(everyone);
});

test("the new row holds only what clubs posted in the last 24 hours, however few, and is empty when nothing was", () => {
  const listed = (id: number, addedHoursAgo: number, announcedHoursAgo: number | null) => event(id, id, {
    source_image_url: null,
    added_at: new Date(NOW_MS - addedHoursAgo * HOUR_MS).toISOString(),
    announced_at: announcedHoursAgo === null ? null : new Date(NOW_MS - announcedHoursAgo * HOUR_MS).toISOString(),
  });
  const stale = [
    listed(1, 1, 25), // Found an hour ago, posted yesterday.
    listed(2, 1, null), // A directory page that names no time.
    listed(3, 72, 72), // An old event with a newer post still counts from when it was added.
  ];
  const fresh = (events: Event[]) => buildEventHighlights(events, NOW_MS).fresh.map(item => item.id);
  expect(fresh([...stale, listed(4, 1, 23), listed(5, 2, 2)])).toEqual([5, 4]);
  expect(fresh([...stale, listed(4, 1, 23)])).toEqual([4]);
  expect(fresh(stale)).toEqual([]);
});

test("a day of new campus events never empties the new row", () => {
  const added = (id: number, hoursAgo: number) => event(id, id, { source_image_url: null, announced_at: new Date(NOW_MS - hoursAgo * HOUR_MS).toISOString() });
  const campus = Array.from({ length: rowCardCount + 3 }, (_, index) => added(100 + index, 1));
  const fresh = buildEventHighlights([...campus, added(1, 20), added(2, 22)], NOW_MS, { campus: new Set(campus.map(item => item.club_id!)), studentGov: new Set(), preview: [] }).fresh;
  expect(fresh.map(item => item.id)).toEqual([1, 2]);
});
