import { expect, test } from "@playwright/test";
import type { Event } from "../src/shared/types";
import type { PaginatedEventsResponse } from "../src/features/events/api/events.api";
import { openNonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import { buildEventFeedFirstScreen, keepDrawnEvents } from "../src/features/events/lib/eventFeedFirstScreen";
import { resolveCampusSeasonFilters, resolveVarsityGamesFilter } from "../src/features/search/api/filterService";
import { controlBox } from "../src/shared/config/controlBox";
import type { SchoolSummary } from "../src/shared/api/schools.api";

const HOUR_MS = 3_600_000;
// Sorting and date sections read the real clock, so the feed is laid out around it.
const NOW_MS = Date.now();
const FIRST_SCREEN = controlBox.eventDiscovery.initialRenderCount;
const timezone = () => "America/Toronto";

function event(id: number, startsInHours: number, overrides: Partial<Event> = {}): Event {
  const startMs = NOW_MS + startsInHours * HOUR_MS;
  return {
    id, title: `Event ${id}`, school: "uwaterloo", club: "Design Club", club_id: 9,
    added_at: new Date(NOW_MS - id * HOUR_MS).toISOString(),
    occurrences: [{ id: id * 10, event_id: id, dtstart_utc: new Date(startMs).toISOString(), dtend_utc: new Date(startMs + HOUR_MS).toISOString() }],
    category: "Arts & Culture", price: 0, food: [], registration: false, campus_season_ids: [],
    ...overrides,
  } as Event;
}

function feed(items: Event[], latest: Event | null): PaginatedEventsResponse {
  return {
    items, total: items.length, page: 1, page_size: items.length, total_pages: 1, generated_at: NOW_MS - HOUR_MS,
    latest_added_event: latest && { title: latest.title, added_at: latest.added_at, club_name: latest.club, club_logo_url: latest.club_logo_url },
  };
}

test("the first screen is the start of the default list as of the time it is cut", () => {
  // Out of order, with two events that ended after the snapshot was generated.
  const upcoming = Array.from({ length: 40 }, (_, index) => event(index + 1, 40 - index));
  const ended = [event(101, -3), event(102, -1.5)];
  const firstScreen = buildEventFeedFirstScreen(feed([...upcoming, ...ended], null), "uwaterloo", timezone, NOW_MS);

  expect(firstScreen.events.map(item => item.id)).toEqual(
    Array.from({ length: FIRST_SCREEN }, (_, index) => 40 - index),
  );
  expect(firstScreen.total).toBe(40);
  expect(firstScreen.listedAtMs).toBe(NOW_MS);
  // Server components hand it to the page as plain data.
  expect(JSON.parse(JSON.stringify(firstScreen))).toEqual(firstScreen);
});

test("a feed shorter than a screen is all there", () => {
  const items = [event(1, 5), event(2, 2), event(3, -4)];
  const firstScreen = buildEventFeedFirstScreen(feed(items, null), "uwaterloo", timezone, NOW_MS);
  expect(firstScreen.events.map(item => item.id)).toEqual([2, 1]);
  expect(firstScreen.total).toBe(2);
});

test("the default list is one start-time order, whatever each event's category", () => {
  // Sessions as [starts, ends] in hours from now; a null end is an event with no end time.
  const withSessions = (id: number, sessions: [number, number | null][], category = "Arts & Culture") => event(id, 0, {
    category,
    occurrences: sessions.map(([startsInHours, endsInHours], index) => ({
      id: id * 10 + index, event_id: id,
      dtstart_utc: new Date(NOW_MS + startsInHours * HOUR_MS).toISOString(),
      dtend_utc: endsInHours === null ? null : new Date(NOW_MS + endsInHours * HOUR_MS).toISOString(),
    })) as unknown as Event["occurrences"],
  });
  const weekHours = 7 * 24;
  // A Saturday on uwaterloo at 5:10 PM, games and dance mixed: one run by start,
  // never one category's run and then another's.
  const items = [
    withSessions(1, [[-3, 1.5], [21, 25.5]], "Games & Recreation"),
    withSessions(2, [[0.4, null]], "Games & Recreation"),
    // A weekly game night goes by tonight's session, not the first of its nine past ones.
    withSessions(3, Array.from({ length: 10 }, (_, week): [number, number] => [0.8 - (9 - week) * weekHours, 4.8 - (9 - week) * weekHours]), "Games & Recreation"),
    withSessions(4, [[-8, 25]]),
    withSessions(5, [[-1, 0.1]]),
    withSessions(6, [[0.3, 1.3]]),
  ];
  const firstScreen = buildEventFeedFirstScreen(feed(items, null), "uwaterloo", timezone, NOW_MS);
  expect(firstScreen.events.map(item => item.id)).toEqual([4, 1, 5, 6, 2, 3]);
});

test("the new line names the event still on that was announced last, whatever was added last", () => {
  const announced = (hours: number) => ({ announced_at: new Date(NOW_MS - hours * HOUR_MS).toISOString() });
  const finished = event(1, -3, announced(0.5));
  const items = [finished, event(2, 4), event(3, 30, announced(5)), event(4, 2, announced(9))];
  expect(buildEventFeedFirstScreen(feed(items, finished), "uwaterloo", timezone, NOW_MS).latestAddedEvent?.title).toBe("Event 3");
  // Nothing announced in the last day: no line.
  const quiet = [event(2, 4), event(5, 8, announced(30))];
  expect(buildEventFeedFirstScreen(feed(quiet, quiet[0]!), "uwaterloo", timezone, NOW_MS).latestAddedEvent).toBeNull();
});

test("the filter row's feed-wide chips see past the first screen", () => {
  const school = {
    slug: "uwaterloo", timezone: "America/Toronto",
    event_seasons: [{
      id: "exam_destress", classification_id: "exam_destress", labels: { en: "Exam de-stress" },
      display_windows: [{ start_date: "2020-01-01", end_date: "2099-12-31" }],
    }],
  } as SchoolSummary;
  const soon = Array.from({ length: 30 }, (_, index) => event(index + 1, index + 1));
  const lateGame = event(90, 200, { sports_game: true });
  const lateExamEvent = event(91, 300, { campus_season_ids: ["exam_destress"] });
  const firstScreen = buildEventFeedFirstScreen(feed([...soon, lateGame, lateExamEvent], null), "uwaterloo", timezone, NOW_MS);

  expect(firstScreen.events.map(item => item.id)).not.toContain(lateGame.id);
  expect(resolveVarsityGamesFilter(firstScreen.filterAvailability, NOW_MS, true)).toEqual({ ready: true, available: true, selected: true });
  expect(resolveCampusSeasonFilters(school, NOW_MS, "en", [], firstScreen.filterAvailability).options.map(option => option.id))
    .toEqual(["exam_destress"]);
  // They hold for the browser's own clock too, until the last of those events ends.
  const afterGame = NOW_MS + 202 * HOUR_MS;
  expect(resolveVarsityGamesFilter(firstScreen.filterAvailability, afterGame, false).available).toBe(false);
  expect(resolveCampusSeasonFilters(school, afterGame, "en", [], firstScreen.filterAvailability).options).toHaveLength(1);
});

test("the complete feed keeps the first screen's objects for the events it drew unchanged", () => {
  const items = Array.from({ length: 30 }, (_, index) => event(index + 1, index + 1));
  const firstScreen = buildEventFeedFirstScreen(feed(items, null), "uwaterloo", timezone, NOW_MS);
  // The first screen reaches the browser as plain data, and the feed separately.
  const drawn = JSON.parse(JSON.stringify(firstScreen)) as typeof firstScreen;
  const loaded = JSON.parse(JSON.stringify(feed(items.map(item => item.id === 2 ? { ...item, title: "Renamed" } : item), null))) as PaginatedEventsResponse;

  const kept = keepDrawnEvents(loaded, drawn)!;
  const drawnById = new Map([...drawn.events, ...Object.values(drawn.highlights).flat()].map(item => [item.id, item]));
  expect(kept.items.find(item => item.id === 1)).toBe(drawnById.get(1));
  // A changed event is the feed's, and one the first screen never drew is too.
  expect(kept.items.find(item => item.id === 2)?.title).toBe("Renamed");
  expect(kept.items.find(item => item.id === 2)).not.toBe(drawnById.get(2));
  expect(drawnById.has(30)).toBe(false);
  expect(kept.items.find(item => item.id === 30)).toBe(loaded.items.find(item => item.id === 30));
  expect(kept.items.map(item => item.id)).toEqual(loaded.items.map(item => item.id));
  expect(kept.generated_at).toBe(loaded.generated_at);
  expect(keepDrawnEvents(undefined, drawn)).toBeUndefined();
  expect(keepDrawnEvents(loaded, null)).toBe(loaded);
});

test("once a school's other hosts are told apart, its first screen is what Clubs only lists", () => {
  // 7 is an office, 8 the student union; every other host is a club.
  const hosts = openNonClubHosts({ slug: "uwaterloo", non_club_hosts: { campus: [7], student_gov: [8] } } as unknown as SchoolSummary);
  const recent = new Date(NOW_MS - HOUR_MS).toISOString();
  const items = [
    event(1, 1, { club_id: 7, announced_at: recent }), event(2, 2, { club_id: 5 }), event(3, 3, { club_id: 8 }),
    event(4, 4, { club_id: 7, cohosts: [{ id: 5 }] as Event["cohosts"] }),
  ];
  const open = buildEventFeedFirstScreen(feed(items, null), "uwaterloo", timezone, NOW_MS, hosts);
  expect(open.events.map(item => item.id)).toEqual([2, 4]);
  expect(open.total).toBe(2);
  expect(open.latestAddedEvent).toBeNull();
  expect(open.highlights.fresh).toEqual([]);

  const closed = buildEventFeedFirstScreen(feed(items, null), "uwaterloo", timezone, NOW_MS, openNonClubHosts({ slug: "uwaterloo" } as SchoolSummary));
  expect(closed.events.map(item => item.id)).toEqual([1, 2, 3, 4]);
  expect(closed.total).toBe(4);
  expect(closed.latestAddedEvent?.title).toBe("Event 1");
});
