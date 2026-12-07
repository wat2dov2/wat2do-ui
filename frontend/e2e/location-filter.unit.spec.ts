import { expect, test } from "@playwright/test";
import type { Event } from "../src/shared/types";
import {
  buildLocationOptions,
  filterEvents,
  locationKey,
  matchesLocationSearch,
} from "../src/features/search/api/searchService";
import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "../src/features/search/api/filterService";
import { getFilterCounts } from "../src/shared/utils/filter";

const NOW = Date.parse("2026-12-07T15:00:00Z");
const upcoming = [{ dtstart_utc: "2026-12-08T22:00:00Z", dtend_utc: "2026-12-08T23:00:00Z" }];
const past = [{ dtstart_utc: "2026-12-01T22:00:00Z", dtend_utc: "2026-12-01T23:00:00Z" }];

function event(id: number, location: string | null, occurrences = upcoming): Event {
  return { id, title: "Workshop", school: "uwaterloo", location, occurrences, food: [], price: 0 } as unknown as Event;
}

const events = [
  event(1, "ML 354"),
  event(2, "ml354"),
  event(3, "  ML   354 "),
  event(4, "SLC Lower Atrium"),
  event(5, "Café Nero"),
  event(6, "Cafe nero"),
  event(7, "DC 1351", past),
  event(8, null),
  event(9, "  "),
];

function listed(selectedLocations: string[]) {
  return filterEvents(events, {
    ...filterStateToStoreValues(EMPTY_FILTER_STATE), selectedLocations, startFrom: "", goingEventIds: [], campusSeasonOptions: [],
  }, () => "America/Toronto").map(item => item.id);
}

test("spellings of one place share a key: case, spaces, punctuation and accents aside", () => {
  expect(locationKey("ML 354")).toBe("ml354");
  expect(locationKey(" ml-354. ")).toBe("ml354");
  expect(locationKey("Café Nero")).toBe(locationKey("CAFE nero"));
  expect(locationKey("E2-2350")).not.toBe(locationKey("E2 2351"));
  expect(locationKey("   ")).toBe("");
});

test("the options are the upcoming events' places, merged, counted, most events first, in their most used spelling", () => {
  expect(buildLocationOptions(events, NOW, [])).toEqual([
    { key: "ml354", label: "ML 354", count: 3 },
    { key: "cafenero", label: "Café Nero", count: 2 },
    { key: "slcloweratrium", label: "SLC Lower Atrium", count: 1 },
  ]);
  // Before the clock is known every event counts, past ones included.
  expect(buildLocationOptions(events, null, []).map(option => option.label)).toContain("DC 1351");
});

test("a chosen place with no upcoming events stays listed so it can be unselected", () => {
  const options = buildLocationOptions(events, NOW, ["DC 1351", "ml 354"]);
  expect(options.at(-1)).toEqual({ key: "dc1351", label: "DC 1351", count: 0 });
  expect(options.filter(option => option.key === "ml354")).toHaveLength(1);
});

test("the search matches names and compact spellings", () => {
  const options = buildLocationOptions(events, NOW, []);
  expect(options.filter(option => matchesLocationSearch(option, "ml3")).map(option => option.label)).toEqual(["ML 354"]);
  expect(options.filter(option => matchesLocationSearch(option, "lower atr")).map(option => option.label)).toEqual(["SLC Lower Atrium"]);
  expect(options.filter(option => matchesLocationSearch(option, "  ")).length).toBe(3);
  expect(options.filter(option => matchesLocationSearch(option, "zzz"))).toEqual([]);
});

test("picked places list their events, any of them, by key", () => {
  expect(listed([])).toEqual([1, 2, 3, 4, 5, 6, 7, 8, 9]);
  expect(listed(["ML 354"])).toEqual([1, 2, 3]);
  expect(listed(["ML 354", "cafe nero"])).toEqual([1, 2, 3, 5, 6]);
  expect(listed(["Nowhere"])).toEqual([]);
  // A part of a name is not a place: the filter picks places, the search box finds words.
  expect(listed(["SLC"])).toEqual([]);
});

test("each picked place counts as one filter", () => {
  const values = filterStateToStoreValues({ ...EMPTY_FILTER_STATE, locations: ["ML 354", "SLC Lower Atrium"] });
  expect(getFilterCounts(values)).toBe(2);
});
