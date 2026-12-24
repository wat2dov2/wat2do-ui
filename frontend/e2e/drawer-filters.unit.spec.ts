import { expect, test } from "@playwright/test";
import type { TFunction } from "i18next";
import { drawerFiltersOn, showOnlyFilters } from "../src/features/search/lib/drawerFilters";
import { getEventQuickFilters, START_FROM_NOW } from "../src/shared/constants/eventFilters";
import { priceRangeLabel } from "../src/shared/utils/filter";
import { filtersWith, type SearchFilters } from "./search-filters-fixture";

const t = ((key: string, options?: { count?: number }) => options?.count === undefined ? key : `${options.count} ${key}`) as TFunction;

const signedIn = { profileCompleted: true, requestGoing: (turnOn: () => void) => turnOn(), t };
const onIn = (filters: SearchFilters) => drawerFiltersOn(filters, showOnlyFilters(filters, signedIn), { t, language: "en-US" });

test("every quick filter is in the short row or in the drawer, and none is in both", () => {
  const { filters } = filtersWith();
  const chips = showOnlyFilters(filters, signedIn).map((filter) => filter.key);
  expect(chips).toEqual(["going", "competitions", "featured", "new", "employersOnCampus", "season-finals", "season-destress", "recurring", "sportsGame"]);
  expect(new Set(chips).size).toBe(chips.length);
  const inTheRow = ["emailed", "date", "location", "freeFoodOnCampus", "moreFilters"];
  const ownDrawerGroup = ["hostScope", "minGoing", "price", "hasFood"];
  // The seasons' chips stand for both season groups of today's row.
  const known = [...inTheRow, ...ownDrawerGroup, ...chips, "campusSeasons", "examDestress"];
  const all = getEventQuickFilters({ profileCompleted: true, sportsGameAvailable: true, hostScopeAvailable: true, emailedEventsListed: true });
  expect(all.map((filter) => filter.id).filter((id) => !known.includes(id))).toEqual([]);
});

test("the drawer's chips turn the same filters on and off as the full row", () => {
  const off = filtersWith();
  for (const filter of showOnlyFilters(off.filters, signedIn)) {
    expect(filter.on).toBe(false);
    filter.toggle();
  }
  expect(off.calls.map(([name, value]) => name === "setAddedSince" ? [name, typeof value, value !== ""] : [name, value])).toEqual([
    ["setGoingFilter", true], ["setCompetitions", true], ["setFeatured", true], ["setAddedSince", "string", true], ["setEmployersOnCampus", true],
    ["toggleCampusSeason", "finals"], ["toggleCampusSeason", "destress"], ["setRecurring", true], ["setSportsGame", true],
  ]);

  const on = filtersWith({ featured: true, addedSince: "2026-12-23T12:00:00Z" });
  for (const filter of showOnlyFilters(on.filters, signedIn)) if (filter.on) filter.toggle();
  expect(on.calls).toEqual([["setFeatured", false], ["setAddedSince", ""]]);
});

test("Going asks a signed-out reader to sign up to turn it on, never to turn it off", () => {
  let asked = 0;
  const signedOut = { profileCompleted: false, requestGoing: () => { asked++; }, t };
  expect(showOnlyFilters(filtersWith().filters, signedOut).some((filter) => filter.key === "going")).toBe(false);
  showOnlyFilters(filtersWith().filters, { ...signedOut, profileCompleted: true }).find((filter) => filter.key === "going")!.toggle();
  expect(asked).toBe(1);
  const left = filtersWith({ goingFilter: true });
  showOnlyFilters(left.filters, signedOut).find((filter) => filter.key === "going")!.toggle();
  expect(asked).toBe(1);
  expect(left.calls).toEqual([["setGoingFilter", false]]);
});

test("nothing shows as on by default, nor for the filters the row itself holds", () => {
  expect(onIn(filtersWith().filters)).toEqual([]);
  expect(onIn(filtersWith({ freeFood: true, dateFilter: "today", selectedLocations: ["SLC"], emailedEventIds: [4] }).filters)).toEqual([]);
});

test("every filter switched on in the drawer shows in the row by name, and a tap there turns just it off", () => {
  const { filters, calls } = filtersWith({
    competitions: true, campusSeasonIds: ["finals"], selectedCategories: ["Music"], hasFoodFilter: true, selectedFoods: ["Pizza"],
    minPrice: "5", maxPrice: "20", selectedDays: ["Friday"], startFrom: "2026-12-20T18:30", minGoing: 10,
    nonClubs: { campus: new Set(), studentGov: new Set(), preview: [] }, hostScope: "all", selectedClubs: ["Chess"], registration: true,
  });
  const on = onIn(filters);
  expect(on.map((filter) => filter.label.replace(/\s/g, " "))).toEqual([
    "filters.competitions", "Finals", "Music", "filters.hasFood", "filters.food: Pizza", "$5 - $20", "Fri",
    "filters.startsFrom: Dec 20, 6:30 PM", ">10 events.goingCount", "filters.hostScope.all", "filters.club: Chess", "filters.registration",
  ]);
  expect(new Set(on.map((filter) => filter.key)).size).toBe(on.length);
  for (const filter of on) filter.turnOff();
  expect(calls).toEqual([
    ["setCompetitions", false], ["toggleCampusSeason", "finals"], ["toggleCategory", "Music"], ["setHasFoodFilter", false], ["setSelectedFoods", []],
    ["setMinPrice", ""], ["setMaxPrice", ""], ["toggleDay", "Friday"], ["setStartFrom", START_FROM_NOW], ["setMinGoing", 0],
    ["setHostScope", "clubs"], ["setSelectedClubs", []], ["setRegistration", false],
  ]);
});

test("an emptied start reads as past events, and the host choice counts only where the reader has one", () => {
  expect(onIn(filtersWith({ startFrom: "" }).filters).map((filter) => filter.label)).toEqual(["events.seePastEvents"]);
  expect(onIn(filtersWith({ hostScope: "all" }).filters)).toEqual([]);
});

test("a price range reads the same on the full row's chip and the short row's", () => {
  expect(priceRangeLabel("", "", "Free")).toBeNull();
  expect(priceRangeLabel("", "0", "Free")).toBe("Free");
  expect(priceRangeLabel("5", "", "Free")).toBe("≥ $5");
  expect(priceRangeLabel("", "20.50", "Free")).toBe("≤ $20.5");
  expect(priceRangeLabel("0", "0", "Free")).toBe("$0 - $0");
});
