import type { FilterState } from "@/shared/types";
import type { ApiSavedEventFiltersResponse } from "@/shared/generated";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import { api } from "@/shared/services/apiClient";
import { SAVED_FILTERS_PENDING_ATTRIBUTE } from "@/features/search/lib/savedFiltersInitScript";
import { StorageService } from "@/shared/services/storageService";
import {
  clearNarrowingFilterState,
  EMPTY_FILTER_STATE,
  isPickedStartFrom,
  isSameFilterState,
  normalizeFilterState,
} from "@/features/search/api/filterService";

/**
 * "My filters": one saved set of events page filters per school. A signed-in
 * reader's set lives on their account (`/users/me/event-filters/{school}`) and
 * follows them to every device; this device keeps a copy either way, which is
 * all a signed-out reader has and what the page applies before it paints.
 */

/** This device's copy of a school's saved set. */
export interface LocalSavedFilters {
  /** Null once the account answered that it has none saved. */
  filters: FilterState | null;
  /** The set came from, or was sent to, the reader's account. */
  synced: boolean;
}

type LocalSavedFiltersBySchool = Record<string, LocalSavedFilters>;

/**
 * What a saved set keeps: the filters that still mean the same next visit. The
 * search, "new since" (a moment) and a picked start or day (dates that pass) are
 * left out, so a saved set never comes back stale.
 */
export function savableFilterState(filters: FilterState): FilterState {
  const normalized = normalizeFilterState(filters);
  return normalizeFilterState({
    ...normalized,
    searchQuery: "",
    addedSince: "",
    startFrom: isPickedStartFrom(normalized.startFrom) ? START_FROM_NOW : normalized.startFrom,
    dateFilter: normalized.dateFilter === "custom" ? "any" : normalized.dateFilter,
    customDate: "",
  });
}

/** Whether `filters` narrows anything a saved set would keep. */
export function hasSavableFilters(filters: FilterState): boolean {
  return !isSameFilterState(savableFilterState(filters), savableFilterState(EMPTY_FILTER_STATE));
}

/** Whether the page's filters are exactly a saved set (a search aside, which no set keeps). */
export function showsSavedFilters(current: FilterState, saved: FilterState | null): boolean {
  return saved !== null && isSameFilterState(savableFilterState(current), saved);
}

/** One string per saved-set worth of filters, so sets can be remembered and compared. */
export function savedFiltersKey(filters: FilterState): string {
  return JSON.stringify(savableFilterState(filters));
}

/** What the bottom bar offers: save the filters, update the saved set, or nothing. */
export type SavedFiltersPrompt = "save" | "update" | null;

/**
 * The bar shows only after the reader changed the filters themselves (never on
 * load), when what a set would keep differs from the saved set (or, with none
 * saved, from no filters), and not for a set the reader said "Not now" to.
 */
export function savedFiltersPrompt(
  current: FilterState,
  saved: FilterState | null,
  { changedByReader, dismissed }: { changedByReader: boolean; dismissed: ReadonlySet<string> },
): SavedFiltersPrompt {
  if (!changedByReader || dismissed.has(savedFiltersKey(current))) return null;
  if (saved) return showsSavedFilters(current, saved) ? null : "update";
  return hasSavableFilters(current) ? "save" : null;
}

/** The sets the reader said "Not now" to this session (newest last, a few at most). */
export function readDismissedSavedFilters(): Set<string> {
  const stored = StorageService.getSessionItem<unknown>(STORAGE_KEYS.SAVED_FILTERS_DISMISSED, []);
  return new Set(Array.isArray(stored) ? stored.filter((key): key is string => typeof key === "string") : []);
}

const DISMISSED_KEPT = 20;

export function dismissSavedFilters(filters: FilterState): Set<string> {
  const keys = [...readDismissedSavedFilters(), savedFiltersKey(filters)].slice(-DISMISSED_KEPT);
  StorageService.setSessionItem(STORAGE_KEYS.SAVED_FILTERS_DISMISSED, keys);
  return new Set(keys);
}

function sameSavedFilters(a: FilterState | null, b: FilterState | null): boolean {
  return a === null || b === null ? a === b : isSameFilterState(a, b);
}

/**
 * What to do once a signed-in reader's account answers with its saved set:
 * upload a set this device saved signed out when the account has none, or keep
 * the account's set as this device's copy and, if the page still shows the old
 * copy (or no filters), the filters it should show instead (null: leave them).
 */
export function reconcileWithAccount(
  local: LocalSavedFilters | undefined,
  fromAccount: FilterState | null,
  current: FilterState,
): { upload: FilterState } | { local: LocalSavedFilters; show: FilterState | null } {
  const previous = local?.filters ?? null;
  if (fromAccount === null && previous !== null && !local?.synced) return { upload: previous };
  const synced = { filters: fromAccount, synced: true };
  if (sameSavedFilters(fromAccount, previous)) return { local: synced, show: null };
  const untouched = previous
    ? showsSavedFilters(current, previous)
    : isSameFilterState(current, clearNarrowingFilterState(current));
  if (!untouched) return { local: synced, show: null };
  const show = fromAccount ?? clearNarrowingFilterState(current);
  return { local: synced, show: { ...show, searchQuery: current.searchQuery, sortBy: current.sortBy, sortOrder: current.sortOrder } };
}

function readAll(): LocalSavedFiltersBySchool {
  const stored = StorageService.getItem<unknown>(STORAGE_KEYS.SAVED_EVENT_FILTERS, null);
  return stored && typeof stored === "object" && !Array.isArray(stored)
    ? stored as LocalSavedFiltersBySchool
    : {};
}

const listeners = new Set<() => void>();
/** Each school's copy as last read, so a component sees one object until the copy changes. */
const snapshots = new Map<string, LocalSavedFilters | undefined>();

function writeAll(all: LocalSavedFiltersBySchool): void {
  if (Object.keys(all).length > 0) StorageService.setItem(STORAGE_KEYS.SAVED_EVENT_FILTERS, all);
  else StorageService.removeItem(STORAGE_KEYS.SAVED_EVENT_FILTERS);
  snapshots.clear();
  for (const listener of listeners) listener();
}

/** For `useSyncExternalStore`: calls `listener` whenever this device's copies change. */
export function subscribeLocalSavedFilters(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** For `useSyncExternalStore`: this device's copy for `school`, the same object until it changes. */
export function localSavedFiltersSnapshot(school: string): LocalSavedFilters | undefined {
  if (!snapshots.has(school)) snapshots.set(school, readLocalSavedFilters(school));
  return snapshots.get(school);
}

/** This device's copy for `school`, normalized; undefined when it has none. */
export function readLocalSavedFilters(school: string): LocalSavedFilters | undefined {
  const record = readAll()[school];
  if (!record || typeof record !== "object") return undefined;
  const filters = record.filters && typeof record.filters === "object"
    ? savableFilterState(normalizeFilterState(record.filters))
    : null;
  return { filters, synced: record.synced === true };
}

export function writeLocalSavedFilters(school: string, record: LocalSavedFilters | undefined): void {
  const all = readAll();
  if (record) all[school] = record;
  else delete all[school];
  writeAll(all);
}

/** The account's copies belong to the account: signing out leaves only sets saved signed out. */
export function forgetSyncedSavedFilters(): void {
  const all = readAll();
  for (const [school, record] of Object.entries(all)) {
    if (record?.synced) delete all[school];
  }
  writeAll(all);
}

function eventFiltersPath(school: string): string {
  return `/users/me/event-filters/${encodeURIComponent(school)}`;
}

/** The signed-in reader's saved set for `school`, normalized; null when none is saved. */
export async function fetchSavedEventFilters(school: string): Promise<FilterState | null> {
  const response = await api.get<ApiSavedEventFiltersResponse>(eventFiltersPath(school));
  return response.filters ? savableFilterState(normalizeFilterState(response.filters)) : null;
}

export async function saveEventFilters(school: string, filters: FilterState): Promise<void> {
  await api.put<ApiSavedEventFiltersResponse>(eventFiltersPath(school), { filters: savableFilterState(filters) });
}

export async function deleteEventFilters(school: string): Promise<void> {
  await api.delete<void>(eventFiltersPath(school));
}

/** The page has applied (or given up on) a saved set: its results may show. */
export function releaseSavedFiltersPending(): void {
  if (typeof document === "undefined") return;
  document.documentElement.removeAttribute(SAVED_FILTERS_PENDING_ATTRIBUTE);
}
