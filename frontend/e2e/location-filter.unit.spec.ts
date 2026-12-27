import { expect, test } from "@playwright/test";
import type { Event, EventHostScope } from "../src/shared/types";
import type { NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import {
  buildLocationOptions,
  buildingLocationValue,
  chooseLocations,
  filterEvents,
  isInHostChoice,
  locationKey,
  matchesLocationSearch,
} from "../src/features/search/api/searchService";
import { buildingResolver, registerBuildingTable } from "../src/shared/lib/campusBuildings";
import { buildingTable } from "../src/shared/campus/buildingTables.server";
import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "../src/features/search/api/filterService";
import { getFilterCounts } from "../src/shared/utils/filter";

// What the page does with the table the server sends for its school.
registerBuildingTable("uwaterloo", buildingTable("uwaterloo"));

const NOW = Date.parse("2026-12-07T15:00:00Z");
const upcoming = [{ dtstart_utc: "2026-12-08T22:00:00Z", dtend_utc: "2026-12-08T23:00:00Z" }];
const past = [{ dtstart_utc: "2026-12-01T22:00:00Z", dtend_utc: "2026-12-01T23:00:00Z" }];

// A school with no building table lists its places as their own text.
function event(id: number, location: string | null, occurrences = upcoming, school = "testu"): Event {
  return { id, title: "Workshop", school, location, occurrences, food: [], price: 0 } as unknown as Event;
}
const place = (label: string, count: number) => ({ value: label, key: locationKey(label), label, count, other: false, searchText: "" });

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

function listed(selectedLocations: string[], from = events) {
  return filterEvents(from, {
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
  expect(buildLocationOptions(events, NOW, [], "testu")).toEqual([place("ML 354", 3), place("Café Nero", 2), place("SLC Lower Atrium", 1)]);
  // Before the clock is known every event counts, past ones included.
  expect(buildLocationOptions(events, null, [], "testu").map(option => option.label)).toContain("DC 1351");
});

test("a chosen place with no upcoming events stays listed so it can be unselected", () => {
  const options = buildLocationOptions(events, NOW, ["DC 1351", "ml 354"], "testu");
  expect(options.at(-1)).toEqual(place("DC 1351", 0));
  expect(options.filter(option => option.key === "ml354")).toHaveLength(1);
});

test("a place counts only what the host choice lists, so its number is what picking it shows", () => {
  const nonClubs: NonClubHosts = { campus: new Set([7]), studentGov: new Set([6]), preview: [] };
  const hosted = [
    { ...event(1, "Palestra"), club_id: 7, sports_game: true },
    { ...event(2, "Palestra"), club_id: 7, sports_game: true },
    { ...event(3, "Houston Hall"), club_id: 5 },
    { ...event(4, "Houston Hall"), club_id: 6 },
  ];
  const offered = (hostScope: EventHostScope, sportsGame = false) => {
    const choice = { ...filterStateToStoreValues(EMPTY_FILTER_STATE), hostScope, sportsGame, nonClubs, startFrom: "", goingEventIds: [], campusSeasonOptions: [] };
    const options = buildLocationOptions(hosted.filter(item => isInHostChoice(item, choice)), NOW, [], "testu");
    if (!sportsGame) {
      for (const option of options) {
        expect(filterEvents(hosted, { ...choice, selectedLocations: [option.value] }, () => "America/Toronto")).toHaveLength(option.count);
      }
    }
    return options.map(option => [option.label, option.count]);
  };
  expect(offered("clubs")).toEqual([["Houston Hall", 1]]);
  expect(offered("all")).toEqual([["Houston Hall", 2], ["Palestra", 2]]);
  expect(offered("institutional")).toEqual([["Palestra", 2], ["Houston Hall", 1]]);
  // Asking for varsity games finds them in every host choice.
  expect(offered("clubs", true)).toContainEqual(["Palestra", 2]);
});

test("the search matches names and compact spellings", () => {
  const options = buildLocationOptions(events, NOW, [], "testu");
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

test("the picked places count as one filter, however many there are", () => {
  const values = filterStateToStoreValues({ ...EMPTY_FILTER_STATE, locations: ["ML 354", "SLC Lower Atrium"] });
  expect(getFilterCounts(values)).toBe(1);
  expect(getFilterCounts(filterStateToStoreValues(EMPTY_FILTER_STATE))).toBe(0);
});

const campus = [
  event(11, "MC 2034", upcoming, "uwaterloo"),
  event(12, "Sisters: MC 2018", upcoming, "uwaterloo"),
  event(13, "Mathematics & Computer 4020", upcoming, "uwaterloo"),
  event(14, "The Bomber", upcoming, "uwaterloo"),
  event(15, "Café Nero", upcoming, "uwaterloo"),
  event(16, "Online", upcoming, "uwaterloo"),
  // "mc" in lower case is not the code, and the code inside a word is not the code.
  event(17, "mcgill room", upcoming, "uwaterloo"),
];
const MC = buildingLocationValue("MC");
const SLC = buildingLocationValue("SLC");

test("a location names a building by the campus map's rule: its code as a word, in capitals, or any of its names", () => {
  const resolve = buildingResolver("uwaterloo")!.resolve;
  expect(resolve("MC 2034")?.id).toBe("MC");
  expect(resolve("Sisters: MC 2018")?.id).toBe("MC");
  expect(resolve("MC-4020")?.id).toBe("MC");
  expect(resolve("Mathematics & Computer 4020")?.id).toBe("MC");
  expect(resolve("The Bomber")?.id).toBe("SLC");
  expect(resolve("mcgill room")).toBeNull();
  expect(resolve("SMC lounge")).toBeNull();
  expect(buildingResolver("testu")).toBeNull();
});

test("at a school with buildings, the options are its buildings with their events summed, then other places", () => {
  const options = buildLocationOptions(campus, NOW, [], "uwaterloo");
  expect(options.map(option => [option.label, option.count, option.other])).toEqual([
    ["MC (Mathematics & Computer)", 3, false],
    ["SLC (Student Life Centre)", 1, false],
    ["Café Nero", 1, true],
    ["mcgill room", 1, true],
    ["Online", 1, true],
  ]);
  expect(options[0]!.value).toBe(MC);
  // Searching reads a building's code and every name it goes by.
  const found = (search: string) => options.filter(option => matchesLocationSearch(option, search)).map(option => option.value);
  expect(found("MC")).toEqual([MC, "mcgill room"]);
  expect(found("mathematics")).toEqual([MC]);
  expect(found("bomber")).toEqual([SLC]);
  // A chosen building with no events stays listed by its name.
  expect(buildLocationOptions(campus, NOW, [buildingLocationValue("DC")], "uwaterloo").at(-1))
    .toMatchObject({ value: buildingLocationValue("DC"), label: "DC (William G. Davis Computer Research Centre)", count: 0 });
});

test("a chosen building lists every event in it, whatever room the location names", () => {
  expect(listed([MC], campus)).toEqual([11, 12, 13]);
  expect(listed([MC, "Café Nero"], campus)).toEqual([11, 12, 13, 15]);
});

test("All picks every place; unpicking one keeps the others, and picking them all again is All", () => {
  const options = buildLocationOptions(campus, NOW, [], "uwaterloo");
  const values = options.map(option => option.value);
  const withoutSlc = chooseLocations([], [SLC], false, options);
  expect(withoutSlc).toEqual(values.filter(value => value !== SLC));
  expect(chooseLocations(withoutSlc, [SLC], true, options)).toEqual([]);
  // A search's matches picked together; once every place is picked that is All.
  expect(chooseLocations([MC], ["Online"], true, options)).toEqual([MC, "Online"]);
  expect(chooseLocations([MC], values.slice(1), true, options)).toEqual([]);
  // Unpicking the last chosen place leaves none chosen, which is every place.
  expect(chooseLocations([MC], [MC], false, options)).toEqual([]);
});

test("after All is cleared, a tap picks just that place", () => {
  const options = buildLocationOptions(campus, NOW, [], "uwaterloo");
  expect(chooseLocations([], [SLC], true, options, true)).toEqual([SLC]);
  expect(chooseLocations([], [SLC, MC], true, options, true)).toEqual([SLC, MC]);
  // Picking every place by hand from none is All again.
  expect(chooseLocations([], options.map(option => option.value), true, options, true)).toEqual([]);
});

