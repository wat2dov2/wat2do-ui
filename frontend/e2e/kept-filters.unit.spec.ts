import { expect, test } from "@playwright/test";
import { setMaxListeners } from "node:events";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { DEFAULT_EVENT_VIEW, START_FROM_NOW } from "../src/shared/constants/eventFilters";
import { EMPTY_FILTER_STATE } from "../src/features/search/api/filterService";
import { keptFiltersInitScript } from "../src/shared/lib/keptFiltersInitScript";
import { newlyAddedSince } from "../src/shared/utils/date";

type ClubStoreModule = typeof import("../src/features/clubs/store/clubFilters.store");
type PositionStoreModule = typeof import("../src/features/positions/store/positionFilters.store");
type SearchStoreModule = typeof import("../src/features/search/store/search.store");
type DirectoryStoreModule = typeof import("../src/shared/store/directoryFilters.store");
type FilterBarModule = typeof import("../src/shared/layout/filter-bar");

/** This browser's localStorage, and a window that carries the sign-out broadcast. */
const storage = new Map<string, string>();
const page = Object.assign(new EventTarget(), {
  localStorage: {
    getItem: (key: string) => storage.get(key) ?? null,
    setItem: (key: string, value: string) => { storage.set(key, String(value)); },
    removeItem: (key: string) => { storage.delete(key); },
  },
});
// Each page load below adds its stores' sign-out listeners to this one window.
setMaxListeners(100, page);
const html = new Map<string, string>();
const browserGlobals = {
  window: page,
  document: { documentElement: { removeAttribute: (name: string) => { html.delete(name); } } },
};
const nodeGlobals = globalThis as Record<string, unknown>;

test.beforeEach(() => {
  storage.clear();
  html.clear();
  Object.assign(globalThis, browserGlobals);
});

test.afterEach(() => {
  delete nodeGlobals.window;
  delete nodeGlobals.document;
});

const src = (path: string) => new URL(`../src/${path}`, import.meta.url);
const requireFromSrc = createRequire(src("index.ts"));
// The test runner's own module loader turns JSX into its component-test objects,
// so the row is rendered with the plain CommonJS React and its components are
// transpiled here, as club-follow-button.unit.spec.ts does.
const { createElement } = requireFromSrc("react") as typeof import("react");
const { renderToStaticMarkup } = requireFromSrc("react-dom/server") as typeof import("react-dom/server");
const directoryStore = requireFromSrc(src("shared/store/directoryFilters.store.ts").pathname) as DirectoryStoreModule;

/**
 * Evaluates a module afresh, as a page load does: a store module gives a new
 * store, empty until a page names its school, reading what this browser kept.
 */
function loadFresh<Module>(path: string, stubs: Record<string, unknown> = {}): Module {
  const filename = src(path);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const loaded = { exports: {} as Module };
  const require = createRequire(filename);
  runInNewContext(outputText, {
    exports: loaded.exports,
    window: page,
    require: (id: string) => {
      if (id in stubs) return stubs[id];
      if (!id.startsWith("@/")) return require(id);
      if (existsSync(src(`${id.slice(2)}.tsx`))) return loadFresh(`${id.slice(2)}.tsx`, stubs);
      return require(src(id.slice(2)).pathname);
    },
  });
  return loaded.exports;
}

const loadClubs = () => loadFresh<ClubStoreModule>("features/clubs/store/clubFilters.store.ts").useClubFiltersStore;
const loadPositions = () => loadFresh<PositionStoreModule>("features/positions/store/positionFilters.store.ts").usePositionFiltersStore;
const loadEvents = () => loadFresh<SearchStoreModule>("features/search/store/search.store.ts");
const kept = (key: string) => JSON.parse(storage.get(key) ?? "null") as Record<string, unknown> | null;

test("a directory's search and filters come back on a reload, with New meaning the last day from now", () => {
  const before = loadClubs();
  before.getState().keepFor("uwaterloo");
  before.getState().setSearchQuery(" chess ");
  before.getState().submitSearch();
  before.getState().setFilters({ activeTab: "followed", selectedCategories: ["Technology"], minEvents: 2, minPositions: 3, addedSince: "2026-11-01T00:00:00.000Z" });
  expect(kept(STORAGE_KEYS.CLUB_FILTERS)).toEqual({
    uwaterloo: { search: "chess", filters: { activeTab: "followed", selectedCategories: ["Technology"], minEvents: 2, minPositions: 3, addedSince: "2026-11-01T00:00:00.000Z" } },
  });

  // The reload: the server's defaults until the page names its school.
  const after = loadClubs();
  expect(after.getState()).toMatchObject({ searchQuery: "", submittedSearch: "", filters: { activeTab: "all" } });
  const pickedAt = Date.now();
  after.getState().keepFor("uwaterloo");
  const restored = after.getState();
  expect(restored).toMatchObject({
    searchQuery: "chess", submittedSearch: "chess",
    filters: { activeTab: "followed", selectedCategories: ["Technology"], minEvents: 2, minPositions: 3 },
    // Coming back is not a query of the reader's: nothing scrolls, nothing is tracked twice.
    queryRevision: 0,
  });
  expect(Math.abs(Date.parse(restored.filters.addedSince!) - Date.parse(newlyAddedSince(new Date(pickedAt))))).toBeLessThan(1000);
  expect(directoryStore.directoryFiltersChanged(restored)).toBe(true);
});

test("the events filters and view come back on a reload, and a handoff made first keeps its filters but the reader's view", () => {
  const before = loadEvents();
  before.useSearchStore.getState().keepFor("uwaterloo");
  before.useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, searchQuery: "pizza", freeFoodOnCampus: true, locations: ["building:dc"] });
  before.useSearchStore.getState().setView("map");
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { searchQuery: "pizza", freeFoodOnCampus: true, locations: ["building:dc"], view: "map" } });

  const after = loadEvents();
  // The server's page: the default view, the grid (Tony, 2026-12-12), until the page names its school.
  expect(after.useSearchStore.getState().view).toBe("grid");
  after.useSearchStore.getState().keepFor("uwaterloo");
  expect(after.useSearchStore.getState()).toMatchObject({
    searchQuery: "pizza", freeFoodOnCampus: true, selectedLocations: ["building:dc"], view: "map", queryRevision: 0,
  });
  expect(after.eventFiltersChanged(after.useSearchStore.getState())).toBe(true);

  // A poster's QR link (or a landing preview) filtered before the page named its school: its filters stay and are
  // kept, shown in the view the reader left.
  const handedOff = loadEvents();
  handedOff.useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, featured: true });
  handedOff.useSearchStore.getState().keepFor("uwaterloo");
  expect(handedOff.useSearchStore.getState()).toMatchObject({ featured: true, freeFoodOnCampus: false, searchQuery: "", view: "map" });
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { featured: true, freeFoodOnCampus: false, view: "map" } });
  // A sign-in coming back puts its own view back after the page named its school, and that is kept.
  handedOff.useSearchStore.getState().setView("calendar");
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { featured: true, view: "calendar" } });
});

test("the list a morning email's link opened lasts that visit alone", () => {
  const before = loadEvents();
  before.useSearchStore.getState().keepFor("uwaterloo");
  before.useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, emailedEventIds: [41, 42] });
  expect(storage.has(STORAGE_KEYS.EVENT_FILTERS)).toBe(false);
  // A filter picked on that list is kept, without the list.
  before.useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, emailedEventIds: [41, 42], featured: true });
  const after = loadEvents();
  after.useSearchStore.getState().keepFor("uwaterloo");
  expect(after.useSearchStore.getState()).toMatchObject({ featured: true, emailedEventIds: [] });
});

test("a view alone is kept, without filters, and the default view keeps nothing", () => {
  const before = loadEvents();
  before.useSearchStore.getState().keepFor("uwaterloo");
  before.useSearchStore.getState().setView("calendar");
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toEqual({ uwaterloo: { view: "calendar" } });

  const after = loadEvents();
  after.useSearchStore.getState().keepFor("uwaterloo");
  expect(after.useSearchStore.getState()).toMatchObject({ view: "calendar", searchQuery: "", featured: false, queryRevision: 0 });
  // A view is no filter: no reset button for it.
  expect(after.eventFiltersChanged(after.useSearchStore.getState())).toBe(false);

  // Back on the default view, with the default filters, nothing is kept.
  after.useSearchStore.getState().setView(DEFAULT_EVENT_VIEW);
  expect(storage.has(STORAGE_KEYS.EVENT_FILTERS)).toBe(false);
  const reloaded = loadEvents();
  reloaded.useSearchStore.getState().keepFor("uwaterloo");
  expect(reloaded.useSearchStore.getState().view).toBe(DEFAULT_EVENT_VIEW);

  // A grid kept while the map was the default (12-12) opens the grid, the default now, and keeps nothing more.
  storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: { view: "grid" } }));
  const keptBefore = loadEvents();
  keptBefore.useSearchStore.getState().keepFor("uwaterloo");
  expect(keptBefore.useSearchStore.getState().view).toBe("grid");
  expect(storage.has(STORAGE_KEYS.EVENT_FILTERS)).toBe(false);
});

test("a school's kept filters never reach another school's page", () => {
  const clubs = loadClubs();
  clubs.getState().keepFor("uwaterloo");
  clubs.getState().setFilters({ selectedCategories: ["Social"] });

  const elsewhere = loadClubs();
  elsewhere.getState().keepFor("ubc");
  expect(elsewhere.getState().filters.selectedCategories).toEqual([]);
  expect(Object.keys(kept(STORAGE_KEYS.CLUB_FILTERS)!)).toEqual(["uwaterloo"]);

  // The same store moving between schools swaps to each school's own copy, or the defaults.
  const events = loadEvents().useSearchStore;
  events.getState().keepFor("uwaterloo");
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, locations: ["building:dc"] });
  events.getState().keepFor("ubc");
  expect(events.getState().selectedLocations).toEqual([]);
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, locations: ["building:nest"] });
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { locations: ["building:dc"] }, ubc: { locations: ["building:nest"] } });
  events.getState().keepFor("uwaterloo");
  expect(events.getState().selectedLocations).toEqual(["building:dc"]);

  // The view too: each school opens on its own, or the default.
  events.getState().setView("map");
  events.getState().keepFor("ubc");
  expect(events.getState().view).toBe(DEFAULT_EVENT_VIEW);
  events.getState().setView("calendar");
  events.getState().keepFor("uwaterloo");
  expect(events.getState().view).toBe("map");
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { view: "map" }, ubc: { view: "calendar" } });
  const mcgill = loadEvents().useSearchStore;
  mcgill.getState().keepFor("mcgill");
  expect(mcgill.getState().view).toBe(DEFAULT_EVENT_VIEW);
});

test("kept copies are validated: unknown or invalid values are dropped, and a broken copy opens the defaults", () => {
  storage.set(STORAGE_KEYS.CLUB_FILTERS, JSON.stringify({
    uwaterloo: { search: 42, filters: { activeTab: "admins", selectedCategories: ["Social", 3, null], minEvents: -4, minPositions: 4, addedSince: "soon", removed: true } },
    ubc: "nonsense",
  }));
  const clubs = loadClubs();
  clubs.getState().keepFor("uwaterloo");
  expect(clubs.getState()).toMatchObject({ searchQuery: "", submittedSearch: "", filters: { activeTab: "all", selectedCategories: ["Social"], minEvents: 0, minPositions: null, addedSince: null } });
  // What is kept now is the checked copy.
  expect(kept(STORAGE_KEYS.CLUB_FILTERS)).toEqual({
    uwaterloo: { search: "", filters: { activeTab: "all", selectedCategories: ["Social"], minEvents: 0, minPositions: null, addedSince: null } },
    ubc: "nonsense",
  });
  const ubc = loadClubs();
  expect(() => ubc.getState().keepFor("ubc")).not.toThrow();
  expect(ubc.getState().filters).toEqual(ubc.getState().defaultFilters);

  storage.set(STORAGE_KEYS.POSITION_FILTERS, JSON.stringify({ uwaterloo: { search: "design", filters: { positionType: "overlord" } } }));
  const positions = loadPositions();
  positions.getState().keepFor("uwaterloo");
  expect(positions.getState()).toMatchObject({ submittedSearch: "design", filters: { positionType: "all", addedSince: null } });

  storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({
    uwaterloo: { categories: "Tech", locations: ["building:dc", 5], freeFoodOnCampus: "true", competitions: true, minGoing: "3", startFrom: "0002-01-01T00:00", bogus: 1 },
  }));
  const events = loadEvents().useSearchStore;
  events.getState().keepFor("uwaterloo");
  expect(events.getState()).toMatchObject({
    selectedCategories: [], selectedLocations: ["building:dc"], freeFoodOnCampus: false, competitions: true, minGoing: 0, startFrom: START_FROM_NOW,
  });
  expect(events.getState()).not.toHaveProperty("bogus");
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)?.uwaterloo).not.toHaveProperty("bogus");

  // A view the page has no longer (or never had) opens the default, and is not kept.
  for (const view of ["list", "side-by-side", 3, null, ["grid"]]) {
    storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: { featured: true, view } }));
    const fresh = loadEvents().useSearchStore;
    fresh.getState().keepFor("uwaterloo");
    expect(fresh.getState()).toMatchObject({ featured: true, view: DEFAULT_EVENT_VIEW });
    expect(kept(STORAGE_KEYS.EVENT_FILTERS)?.uwaterloo).not.toHaveProperty("view");
  }
  // Nor does one come back over a handoff.
  storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: { view: "list" } }));
  const handedOff = loadEvents().useSearchStore;
  handedOff.getState().setFilterState({ ...EMPTY_FILTER_STATE, featured: true });
  handedOff.getState().keepFor("uwaterloo");
  expect(handedOff.getState().view).toBe(DEFAULT_EVENT_VIEW);

  // Not JSON at all, or not an object of schools.
  for (const raw of ["{oops", "[1,2]", "7"]) {
    storage.set(STORAGE_KEYS.POSITION_FILTERS, raw);
    const fresh = loadPositions();
    expect(() => fresh.getState().keepFor("uwaterloo")).not.toThrow();
    expect(fresh.getState()).toMatchObject({ submittedSearch: "", filters: { positionType: "all" } });
  }
});

test("the host choice comes back, and an off Clubs only chip is read as everyone's events for the accounts that had the chip", () => {
  const picked = loadEvents().useSearchStore;
  picked.getState().keepFor("uwaterloo");
  picked.getState().setFilterState({ ...EMPTY_FILTER_STATE, hostScope: "institutional" });
  const reloaded = loadEvents().useSearchStore;
  reloaded.getState().keepFor("uwaterloo");
  expect(reloaded.getState().hostScope).toBe("institutional");
  // The varsity games chip shows Clubs and university to a reader on Clubs only, whose own choice is what is kept.
  reloaded.getState().setFilterState({ ...EMPTY_FILTER_STATE, sportsGame: true });
  const withGames = loadEvents().useSearchStore;
  withGames.getState().keepFor("uwaterloo");
  expect(withGames.getState()).toMatchObject({ sportsGame: true, hostScope: "clubs" });

  // What a copy kept until 2026-12-23 comes back as.
  const reopened = (copy: object, campusEvents: boolean) => {
    storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: copy }));
    const events = loadFresh<SearchStoreModule>("features/search/store/search.store.ts", {
      "@/features/auth/api/userRepository": { loadUserProfile: () => ({ campusEvents }) },
    }).useSearchStore;
    events.getState().keepFor("uwaterloo");
    return events.getState();
  };
  expect(reopened({ clubsOnly: true }, true).hostScope).toBe("clubs");
  expect(reopened({ featured: true, clubsOnly: false }, true)).toMatchObject({ featured: true, hostScope: "all" });
  expect(reopened({ featured: true }, true).hostScope).toBe("clubs");
  // Every other reader's copy recorded an off nobody chose.
  expect(reopened({ featured: true, clubsOnly: false }, false)).toMatchObject({ featured: true, hostScope: "clubs" });
});

test("reset starts the page over and forgets its school's kept copy, and filters back at the defaults keep none", () => {
  const positions = loadPositions();
  positions.getState().keepFor("ubc");
  positions.getState().setFilters({ positionType: "volunteer" });
  positions.getState().keepFor("uwaterloo");
  positions.getState().setSearchQuery("treasurer");
  positions.getState().submitSearch();
  positions.getState().setFilters({ positionType: "committee" });
  expect(Object.keys(kept(STORAGE_KEYS.POSITION_FILTERS)!)).toEqual(["ubc", "uwaterloo"]);
  const revision = positions.getState().queryRevision;
  positions.getState().resetFilters();
  expect(positions.getState()).toMatchObject({ searchQuery: "", submittedSearch: "", filters: { positionType: "all" }, queryRevision: revision + 1 });
  expect(kept(STORAGE_KEYS.POSITION_FILTERS)).toEqual({ ubc: { search: "", filters: { positionType: "volunteer", addedSince: null, past: false } } });

  const events = loadEvents().useSearchStore;
  events.getState().keepFor("uwaterloo");
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, sortOrder: "desc" });
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { sortOrder: "desc" } });
  events.getState().resetFilters();
  expect(storage.has(STORAGE_KEYS.EVENT_FILTERS)).toBe(false);
  // Unticking the last filter by hand is the defaults too: nothing is kept.
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, featured: true });
  events.getState().setFilterState(EMPTY_FILTER_STATE);
  expect(storage.has(STORAGE_KEYS.EVENT_FILTERS)).toBe(false);

  // Reset starts the filters over, not the view: it stays, and stays kept.
  events.getState().setView("calendar");
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, featured: true, searchQuery: "jazz" });
  events.getState().resetFilters();
  expect(events.getState()).toMatchObject({ view: "calendar", featured: false, searchQuery: "" });
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toEqual({ uwaterloo: { view: "calendar" } });
});

test("signing out forgets every school's kept filters and view", () => {
  const clubs = loadClubs();
  clubs.getState().keepFor("uwaterloo");
  clubs.getState().setFilters({ minEvents: 3 });
  storage.set(STORAGE_KEYS.CLUB_FILTERS, JSON.stringify({ ...kept(STORAGE_KEYS.CLUB_FILTERS), ubc: { search: "chess", filters: {} } }));
  const events = loadEvents().useSearchStore;
  events.getState().keepFor("uwaterloo");
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, recurring: true });
  events.getState().setView("map");
  storage.set(STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ ...kept(STORAGE_KEYS.EVENT_FILTERS), ubc: { view: "calendar" } }));
  expect(storage.size).toBe(2);

  page.dispatchEvent(new Event("auth-user-logout"));
  expect(storage.size).toBe(0);
  expect(clubs.getState().filters.minEvents).toBe(0);
  expect(events.getState()).toMatchObject({ recurring: false, view: DEFAULT_EVENT_VIEW });
  // Signed out, the reader's next filters are kept again.
  events.getState().setFilterState({ ...EMPTY_FILTER_STATE, recurring: true });
  expect(kept(STORAGE_KEYS.EVENT_FILTERS)).toMatchObject({ uwaterloo: { recurring: true } });
});

test("the reset button shows only while the search or filters differ from the defaults", () => {
  const clubs = loadClubs();
  const changed = () => directoryStore.directoryFiltersChanged(clubs.getState());
  expect(changed()).toBe(false);
  clubs.getState().setSearchQuery("chess");
  expect(changed()).toBe(true);
  clubs.getState().setSearchQuery("");
  clubs.getState().setFilters({ activeTab: "claimed" });
  expect(changed()).toBe(true);
  clubs.getState().resetFilters();
  expect(changed()).toBe(false);

  const { useSearchStore, eventFiltersChanged } = loadEvents();
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(false);
  // The view is how the results show, not a filter.
  useSearchStore.getState().setView("calendar");
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(false);
  useSearchStore.getState().setFilterState({ ...EMPTY_FILTER_STATE, startFrom: "" });
  expect(eventFiltersChanged(useSearchStore.getState())).toBe(true);

  // The row always keeps the button's room, so nothing moves when a filter goes on, and shows it only when given a reset.
  const { FilterBar } = loadFresh<FilterBarModule>("shared/layout/filter-bar.tsx", {
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key }) },
  });
  const row = (onReset?: () => void) => renderToStaticMarkup(createElement(FilterBar, { onReset }, createElement("button", null, "Free food")));
  const resetButton = (html: string) => html.match(/<button[^>]*filters\.resetFilters[^>]*>/)?.[0];
  expect(resetButton(row())).toMatch(/\binvisible\b/);
  expect(resetButton(row(() => {}))).not.toMatch(/\binvisible\b/);
  expect(resetButton(row(() => {}))).toContain("hit-area");
});

test("a reload hides the server's default results only while this school's kept filters or view wait to come back", () => {
  const run = (stored: string | null, school: string, address?: { search: string; linkParam: string }) => {
    const attributes: Record<string, string> = {};
    const timers: (() => void)[] = [];
    new Function("document", "localStorage", "setTimeout", "location", keptFiltersInitScript(STORAGE_KEYS.EVENT_FILTERS, school, address?.linkParam))(
      { documentElement: { setAttribute: (name: string, value: string) => { attributes[name] = value; }, removeAttribute: (name: string) => { delete attributes[name]; } } },
      { getItem: (key: string) => key === STORAGE_KEYS.EVENT_FILTERS ? stored : null },
      (callback: () => void) => { timers.push(callback); },
      { search: address?.search },
    );
    return { attributes, timers };
  };
  const stored = JSON.stringify({ uwaterloo: { featured: true } });
  const waiting = run(stored, "uwaterloo");
  expect(waiting.attributes).toEqual({ "data-kept-filters": "pending" });
  // If the page never puts them back (its code failed), the results show anyway.
  waiting.timers.forEach(callback => callback());
  expect(waiting.attributes).toEqual({});
  expect(run(stored, "ubc").attributes).toEqual({});
  expect(run(null, "uwaterloo").attributes).toEqual({});
  expect(run("{oops", "uwaterloo").attributes).toEqual({});
  // A kept view alone waits too: the server drew the default one.
  expect(run(JSON.stringify({ uwaterloo: { view: "map" } }), "uwaterloo").attributes).toEqual({ "data-kept-filters": "pending" });

  // So does a filter a link carries in the address, on a browser that kept nothing.
  expect(run(null, "uwaterloo", { search: "?positions=3", linkParam: "positions" }).attributes).toEqual({ "data-kept-filters": "pending" });
  expect(run(null, "uwaterloo", { search: "?claim=1", linkParam: "positions" }).attributes).toEqual({});

  // The page lifts the mark once it has put them back.
  html.set("data-kept-filters", "pending");
  const events = loadEvents().useSearchStore;
  storage.set(STORAGE_KEYS.EVENT_FILTERS, stored);
  events.getState().keepFor("uwaterloo");
  expect(html.has("data-kept-filters")).toBe(false);
  expect(events.getState().featured).toBe(true);
});
