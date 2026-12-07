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
import { EMPTY_FILTER_STATE } from "../src/features/search/api/filterService";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { START_FROM_NOW } from "../src/shared/constants/eventFilters";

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

const mine = { ...EMPTY_FILTER_STATE, locations: ["ML 354"], freeFoodOnCampus: true, dateFilter: "thisWeek" as const };

test("a saved set keeps what still means the same next visit, never a search or a dated choice", () => {
  const saved = savableFilterState({
    ...mine, searchQuery: "hack", addedSince: "2026-12-06T12:00:00.000Z", startFrom: "2026-12-10T18:00",
  });
  expect(saved).toEqual({ ...mine, startFrom: START_FROM_NOW });
  expect(savableFilterState({ ...mine, dateFilter: "custom", customDate: "2026-12-10" }).dateFilter).toBe("any");
  // "Show past events" (no start) is a lasting choice, so it is kept.
  expect(savableFilterState({ ...mine, startFrom: "" }).startFrom).toBe("");
  expect(hasSavableFilters(EMPTY_FILTER_STATE)).toBe(false);
  expect(hasSavableFilters({ ...EMPTY_FILTER_STATE, searchQuery: "hack" })).toBe(false);
  expect(hasSavableFilters(mine)).toBe(true);
});

test("the page shows a saved set whatever its search, and not once a filter moves", () => {
  const saved = savableFilterState(mine);
  expect(showsSavedFilters({ ...mine, searchQuery: "hack" }, saved)).toBe(true);
  expect(showsSavedFilters({ ...mine, featured: true }, saved)).toBe(false);
  expect(showsSavedFilters(mine, null)).toBe(false);
});

test("this device keeps one set per school, normalized on the way back", () => {
  expect(readLocalSavedFilters("uwaterloo")).toBeUndefined();
  writeLocalSavedFilters("uwaterloo", { filters: mine, synced: false });
  writeLocalSavedFilters("ubc", { filters: null, synced: true });
  expect(readLocalSavedFilters("uwaterloo")).toEqual({ filters: mine, synced: false });
  expect(readLocalSavedFilters("ubc")).toEqual({ filters: null, synced: true });

  // A tampered or older copy cannot narrow the list with anything the filters do not know.
  storage.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, JSON.stringify({ uwaterloo: { filters: { locations: ["SLC", 4], eventFormat: "online" } } }));
  expect(readLocalSavedFilters("uwaterloo")).toEqual({ filters: { ...EMPTY_FILTER_STATE, locations: ["SLC"] }, synced: false });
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

test("the account's set replaces this device's copy only while the reader has not moved the filters", () => {
  const theirs = savableFilterState({ ...EMPTY_FILTER_STATE, featured: true });
  const ours = savableFilterState(mine);
  // Another device saved a new set: the page swaps to it, keeping the reader's search.
  expect(reconcileWithAccount({ filters: ours, synced: true }, theirs, { ...ours, searchQuery: "hack" }))
    .toEqual({ local: { filters: theirs, synced: true }, show: { ...theirs, searchQuery: "hack" } });
  // The reader already changed a filter: theirs is kept for next time, the page is left alone.
  expect(reconcileWithAccount({ filters: ours, synced: true }, theirs, { ...ours, recurring: true }))
    .toEqual({ local: { filters: theirs, synced: true }, show: null });
  // A first visit on this device: the account's set applies over the unfiltered page.
  expect(reconcileWithAccount(undefined, theirs, EMPTY_FILTER_STATE)).toEqual({ local: { filters: theirs, synced: true }, show: theirs });
  // Cleared on another device: this device's copy goes, and so do the filters it put on the page.
  expect(reconcileWithAccount({ filters: ours, synced: true }, null, ours)).toEqual({ local: { filters: null, synced: true }, show: EMPTY_FILTER_STATE });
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
  expect(savedFiltersPrompt({ ...EMPTY_FILTER_STATE, searchQuery: "hack" }, null, { changedByReader: true, dismissed: none })).toBeNull();
  expect(savedFiltersPrompt({ ...EMPTY_FILTER_STATE, dateFilter: "custom", customDate: "2026-12-10" }, null, { changedByReader: true, dismissed: none })).toBeNull();
  // A saved set: quiet while the page shows it (whatever the search), "update" once a filter moves.
  expect(savedFiltersPrompt({ ...mine, searchQuery: "hack" }, saved, { changedByReader: true, dismissed: none })).toBeNull();
  expect(savedFiltersPrompt({ ...mine, featured: true }, saved, { changedByReader: true, dismissed: none })).toBe("update");
  // "Not now" holds for that set this session; another set is offered again.
  const dismissed = dismissSavedFilters({ ...mine, featured: true, searchQuery: "ignored" });
  expect(readDismissedSavedFilters()).toEqual(dismissed);
  expect(savedFiltersPrompt({ ...mine, featured: true }, saved, { changedByReader: true, dismissed })).toBeNull();
  expect(savedFiltersPrompt({ ...mine, recurring: true }, saved, { changedByReader: true, dismissed })).toBe("update");
});
