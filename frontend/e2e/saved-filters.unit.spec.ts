import { runInNewContext } from "node:vm";
import { expect, test } from "@playwright/test";
import {
  dismissSavedFilters,
  forgetSyncedSavedFilters,
  readDismissedSavedFilters,
  savedFiltersPrompt,
  hasSavableFilters,
  readLocalSavedFilters,
  reconcileWithAccount,
  savableFilterState,
  showsSavedFilters,
  writeLocalSavedFilters,
} from "../src/features/search/api/savedFilters";
import { savedFiltersInitScript } from "../src/features/search/lib/savedFiltersInitScript";
import { useSearchStore } from "../src/features/search/store/search.store";
import { EMPTY_FILTER_STATE } from "../src/features/search/api/filterService";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { DEFAULT_EVENT_VIEW, START_FROM_NOW } from "../src/shared/constants/eventFilters";
import { registerBuildingTable } from "../src/shared/lib/campusBuildings";
import { buildingTable } from "../src/shared/campus/buildingTables.server";

// The page hands the browser its school's building table; saved rooms come back as its buildings.
registerBuildingTable("uwaterloo", buildingTable("uwaterloo"));

class MemoryStorage {
  private items = new Map<string, string>();
  getItem(key: string) { return this.items.get(key) ?? null; }
  setItem(key: string, value: string) { this.items.set(key, value); }
  removeItem(key: string) { this.items.delete(key); }
}

let storage: MemoryStorage;
test.beforeEach(() => {
  storage = new MemoryStorage();
  Object.assign(globalThis, { document: {}, window: { localStorage: storage, sessionStorage: new MemoryStorage() } });
});
test.afterEach(() => {
  delete (globalThis as { document?: unknown }).document;
  delete (globalThis as { window?: unknown }).window;
});

/** The page as it opens: no filters, in the default view (the map). */
const opening = { ...EMPTY_FILTER_STATE, view: DEFAULT_EVENT_VIEW };
const mine = { ...opening, locations: ["Café Nero"], freeFoodOnCampus: true, dateFilter: "thisWeek" as const };

test("the events page opens on the map", () => {
  expect(DEFAULT_EVENT_VIEW).toBe("map");
});

test("a saved set keeps its view and what still means the same next visit, never a search or a dated choice", () => {
  const saved = savableFilterState({
    ...mine, searchQuery: "hack", addedSince: "2026-12-06T12:00:00.000Z", startFrom: "2026-12-10T18:00",
  });
  expect(saved).toEqual({ ...mine, startFrom: START_FROM_NOW });
  expect(savableFilterState({ ...mine, view: "calendar" }).view).toBe("calendar");
  expect(savableFilterState({ ...mine, dateFilter: "custom", customDate: "2026-12-10" }).dateFilter).toBe("any");
  // "Show past events" (no start) is a lasting choice, so it is kept.
  expect(savableFilterState({ ...mine, startFrom: "" }).startFrom).toBe("");
  expect(hasSavableFilters(opening)).toBe(false);
  expect(hasSavableFilters({ ...opening, searchQuery: "hack" })).toBe(false);
  expect(hasSavableFilters(mine)).toBe(true);
  // Another view alone is worth saving.
  expect(hasSavableFilters({ ...opening, view: "grid" })).toBe(true);
});

test("a view the reader picks counts as their change, a saved set's view does not, and neither is a new query", () => {
  const { queryRevision } = useSearchStore.getState();
  expect(useSearchStore.getState().view).toBe(DEFAULT_EVENT_VIEW);
  useSearchStore.getState().setView("grid", "saved");
  expect(useSearchStore.getState()).toMatchObject({ view: "grid", viewPickedByReader: false, queryRevision });
  useSearchStore.getState().setView("calendar");
  expect(useSearchStore.getState()).toMatchObject({ view: "calendar", viewPickedByReader: true, queryRevision });
  // Clearing the filters leaves the view.
  useSearchStore.getState().clearAllFilters();
  expect(useSearchStore.getState().view).toBe("calendar");
  useSearchStore.getState().setView(DEFAULT_EVENT_VIEW, "saved");
});

test("a set saved before views were kept, or with a view the site does not know, opens on the default view", () => {
  expect(savableFilterState({ freeFoodOnCampus: true })).toEqual({ ...opening, freeFoodOnCampus: true });
  expect(savableFilterState({ freeFoodOnCampus: true, view: "list" }).view).toBe(DEFAULT_EVENT_VIEW);
});

test("the page shows a saved set whatever its search, and not once a filter or the view moves", () => {
  const saved = savableFilterState(mine);
  expect(showsSavedFilters({ ...mine, searchQuery: "hack" }, saved)).toBe(true);
  expect(showsSavedFilters({ ...mine, featured: true }, saved)).toBe(false);
  expect(showsSavedFilters({ ...mine, view: "grid" }, saved)).toBe(false);
  expect(showsSavedFilters(mine, null)).toBe(false);
});

test("this device keeps one set per school, normalized on the way back", () => {
  expect(readLocalSavedFilters("uwaterloo")).toBeUndefined();
  writeLocalSavedFilters("uwaterloo", { filters: mine, synced: false });
  writeLocalSavedFilters("ubc", { filters: null, synced: true });
  expect(readLocalSavedFilters("uwaterloo")).toEqual({ filters: mine, synced: false });
  expect(readLocalSavedFilters("ubc")).toEqual({ filters: null, synced: true });

  // A tampered or older copy cannot narrow the list with anything the filters do not know.
  storage.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, JSON.stringify({ uwaterloo: { filters: { locations: ["Café Nero", 4], eventFormat: "online" } } }));
  expect(readLocalSavedFilters("uwaterloo")).toEqual({ filters: { ...opening, locations: ["Café Nero"] }, synced: false });
  // A room saved before the filter offered buildings comes back as its building.
  storage.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, JSON.stringify({ uwaterloo: { filters: { locations: ["MC 2034", "Sisters: MC 2018"] } } }));
  expect(readLocalSavedFilters("uwaterloo")?.filters?.locations).toEqual(["building:MC"]);
  // A copy saved in another view opens in it.
  storage.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, JSON.stringify({ uwaterloo: { filters: { ...mine, view: "grid" } } }));
  expect(readLocalSavedFilters("uwaterloo")?.filters?.view).toBe("grid");
  storage.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, "[1]");
  expect(readLocalSavedFilters("uwaterloo")).toBeUndefined();
});

test("signing out forgets the account's copies and keeps sets saved signed out", () => {
  writeLocalSavedFilters("uwaterloo", { filters: mine, synced: true });
  writeLocalSavedFilters("ubc", { filters: mine, synced: false });
  forgetSyncedSavedFilters();
  expect(readLocalSavedFilters("uwaterloo")).toBeUndefined();
  expect(readLocalSavedFilters("ubc")).toEqual({ filters: mine, synced: false });
  writeLocalSavedFilters("ubc", undefined);
  expect(storage.getItem(STORAGE_KEYS.SAVED_EVENT_FILTERS)).toBeNull();
});

function pendingAfterInitScript(school: string, items: Record<string, unknown>): string | null {
  const attributes = new Map<string, string>();
  const local = new MemoryStorage();
  for (const [key, value] of Object.entries(items)) local.setItem(key, JSON.stringify(value));
  runInNewContext(savedFiltersInitScript(school), {
    localStorage: local,
    setTimeout: () => 0,
    document: {
      documentElement: {
        setAttribute: (name: string, value: string) => attributes.set(name, value),
        removeAttribute: (name: string) => attributes.delete(name),
      },
    },
  });
  return attributes.get("data-saved-filters") ?? null;
}

test("the server's shared results wait only for readers who may have a saved set", () => {
  const saved = { [STORAGE_KEYS.SAVED_EVENT_FILTERS]: { uwaterloo: { filters: mine, synced: false } } };
  expect(pendingAfterInitScript("uwaterloo", saved)).toBe("pending");
  expect(pendingAfterInitScript("ubc", saved)).toBeNull();
  expect(pendingAfterInitScript("uwaterloo", {})).toBeNull();
  // A signed-in reader's account may hold one this device has not seen, until it answers once.
  expect(pendingAfterInitScript("uwaterloo", { [STORAGE_KEYS.USER_EMAIL]: "reader@uwaterloo.ca" })).toBe("pending");
  expect(pendingAfterInitScript("uwaterloo", {
    [STORAGE_KEYS.USER_EMAIL]: "reader@uwaterloo.ca",
    [STORAGE_KEYS.SAVED_EVENT_FILTERS]: { uwaterloo: { filters: null, synced: true } },
  })).toBeNull();
});

test("the account's set replaces this device's copy only while the reader has not moved the filters or the view", () => {
  const theirs = savableFilterState({ ...opening, featured: true, view: "grid" });
  const ours = savableFilterState(mine);
  // Another device saved a new set: the page swaps to it, keeping the reader's search.
  expect(reconcileWithAccount({ filters: ours, synced: true }, theirs, { ...ours, searchQuery: "hack" }))
    .toEqual({ local: { filters: theirs, synced: true }, show: { ...theirs, searchQuery: "hack" } });
  // The reader already changed a filter: theirs is kept for next time, the page is left alone.
  expect(reconcileWithAccount({ filters: ours, synced: true }, theirs, { ...ours, recurring: true }))
    .toEqual({ local: { filters: theirs, synced: true }, show: null });
  // Or the view.
  expect(reconcileWithAccount({ filters: ours, synced: true }, theirs, { ...ours, view: "calendar" }))
    .toEqual({ local: { filters: theirs, synced: true }, show: null });
  // A first visit on this device: the account's set (its view included) applies over the unfiltered page.
  expect(reconcileWithAccount(undefined, theirs, opening)).toEqual({ local: { filters: theirs, synced: true }, show: theirs });
  // Not once the reader picked another view before the account answered.
  expect(reconcileWithAccount(undefined, theirs, { ...opening, view: "calendar" })).toEqual({ local: { filters: theirs, synced: true }, show: null });
  // Cleared on another device: this device's copy goes, and so do the filters and view it put on the page.
  expect(reconcileWithAccount({ filters: theirs, synced: true }, null, theirs)).toEqual({ local: { filters: null, synced: true }, show: opening });
  // Nothing changed.
  expect(reconcileWithAccount({ filters: ours, synced: true }, ours, ours)).toEqual({ local: { filters: ours, synced: true }, show: null });
  // A set saved signed out becomes the account's when it has none, and is never dropped.
  expect(reconcileWithAccount({ filters: ours, synced: false }, null, ours)).toEqual({ upload: ours });
});

test("the bar asks only after the reader changes what a set keeps, and not again once dismissed", () => {
  const none = new Set<string>();
  const saved = savableFilterState(mine);
  // Never on load: nothing the reader did yet.
  expect(savedFiltersPrompt(mine, null, { changedByReader: false, dismissed: none })).toBeNull();
  // Nothing saved: offer to save any filters a set would keep, never a search alone or a picked date.
  expect(savedFiltersPrompt(mine, null, { changedByReader: true, dismissed: none })).toBe("save");
  expect(savedFiltersPrompt({ ...opening, searchQuery: "hack" }, null, { changedByReader: true, dismissed: none })).toBeNull();
  expect(savedFiltersPrompt({ ...opening, dateFilter: "custom", customDate: "2026-12-10" }, null, { changedByReader: true, dismissed: none })).toBeNull();
  // A view other than the one the page opens on is offered too, and going back to it takes the offer away.
  expect(savedFiltersPrompt({ ...opening, view: "grid" }, null, { changedByReader: true, dismissed: none })).toBe("save");
  expect(savedFiltersPrompt(opening, null, { changedByReader: true, dismissed: none })).toBeNull();
  // A saved set: quiet while the page shows it (whatever the search), "update" once a filter or the view moves.
  expect(savedFiltersPrompt({ ...mine, searchQuery: "hack" }, saved, { changedByReader: true, dismissed: none })).toBeNull();
  expect(savedFiltersPrompt({ ...mine, featured: true }, saved, { changedByReader: true, dismissed: none })).toBe("update");
  expect(savedFiltersPrompt({ ...mine, view: "calendar" }, saved, { changedByReader: true, dismissed: none })).toBe("update");
  // "Close" holds for that set this session; another set is offered again.
  const dismissed = dismissSavedFilters({ ...mine, featured: true, searchQuery: "ignored" });
  expect(readDismissedSavedFilters()).toEqual(dismissed);
  expect(savedFiltersPrompt({ ...mine, featured: true }, saved, { changedByReader: true, dismissed })).toBeNull();
  expect(savedFiltersPrompt({ ...mine, recurring: true }, saved, { changedByReader: true, dismissed })).toBe("update");
  // The same filters in another view are another set.
  expect(savedFiltersPrompt({ ...mine, featured: true, view: "grid" }, saved, { changedByReader: true, dismissed })).toBe("update");
});
