/**
 * Directory Filters Stores (Zustand)
 *
 * The search box and filters of a directory page (clubs, positions). They live
 * in a store rather than in the page, so they outlive it: leaving for a club's
 * page and coming back, by its "All clubs" link or the browser's Back, finds the
 * directory searched and filtered as it was left. A reload or a later visit
 * finds them too, kept per school in this browser (keptFilters), until the
 * reader resets them. The events page keeps its filters the same way, in the
 * search store.
 *
 * Each directory names its own filters, and how a kept copy of them is read
 * back; the search box works the same in all of them. Signing out starts every
 * directory over, like the events filters.
 */

import { create, type StoreApi, type UseBoundStore } from "zustand";
import { keepFiltersPerSchool, keptRecord } from "@/shared/store/keptFilters";

export interface DirectoryFiltersState<Filters extends object> {
  /** What the search box holds, submitted or not. */
  searchQuery: string;
  /** The search the list applies. */
  submittedSearch: string;
  /** Counts the reader's searches (a repeated one too) and filter changes. */
  queryRevision: number;
  filters: Filters;
  /** The filters a directory opens with, and a reset goes back to. */
  defaultFilters: Filters;
  setSearchQuery: (query: string) => void;
  /** Applies what the search box holds. */
  submitSearch: () => void;
  /** Empties the search box and applies that. */
  clearSearch: () => void;
  /** Fills the search box with `query` and applies it with `filters`. */
  searchFor: (query: string, filters: Filters) => void;
  setFilters: (update: Partial<Filters> | ((current: Filters) => Partial<Filters>)) => void;
  /** Starts the search and filters over, and forgets the kept copy. */
  resetFilters: () => void;
  /** Keeps the search and filters for `school` (useKeptFilters). */
  keepFor: (school: string) => void;
}

export type DirectoryFiltersStore<Filters extends object> = UseBoundStore<StoreApi<DirectoryFiltersState<Filters>>>;

interface DirectoryFiltersOptions<Filters extends object> {
  /** Where this browser keeps the directory's search and filters (STORAGE_KEYS). */
  storageKey: string;
  /** The filters from a kept copy, each value checked; anything missing or invalid takes its default. */
  restoreFilters: (kept: Record<string, unknown>) => Filters;
}

/** What a reload brings back: the applied search and the filters; null at the defaults. */
function keptCopy<Filters extends object>(state: DirectoryFiltersState<Filters>) {
  return state.submittedSearch === "" && JSON.stringify(state.filters) === JSON.stringify(state.defaultFilters)
    ? null
    : { search: state.submittedSearch, filters: state.filters };
}

/** Whether the directory shows anything but its defaults: a search, typed or applied, or a filter. */
export function directoryFiltersChanged<Filters extends object>(state: DirectoryFiltersState<Filters>): boolean {
  return state.searchQuery.trim() !== "" || keptCopy(state) !== null;
}

export function createDirectoryFiltersStore<Filters extends object>(
  defaultFilters: Filters,
  { storageKey, restoreFilters }: DirectoryFiltersOptions<Filters>,
): DirectoryFiltersStore<Filters> {
  const store = create<DirectoryFiltersState<Filters>>()((set, _get, api) => ({
    searchQuery: "",
    submittedSearch: "",
    queryRevision: 0,
    filters: defaultFilters,
    defaultFilters,
    setSearchQuery: (searchQuery) => set({ searchQuery }),
    submitSearch: () => set((state) => ({ submittedSearch: state.searchQuery.trim(), queryRevision: state.queryRevision + 1 })),
    clearSearch: () => set((state) => ({ searchQuery: "", submittedSearch: "", queryRevision: state.queryRevision + 1 })),
    searchFor: (query, filters) => set((state) => ({
      searchQuery: query,
      submittedSearch: query,
      filters,
      queryRevision: state.queryRevision + 1,
    })),
    setFilters: (update) => set((state) => ({
      filters: { ...state.filters, ...(typeof update === "function" ? update(state.filters) : update) },
      queryRevision: state.queryRevision + 1,
    })),
    resetFilters: () => set((state) => ({
      searchQuery: "",
      submittedSearch: "",
      filters: defaultFilters,
      queryRevision: state.queryRevision + 1,
    })),
    keepFor: keepFiltersPerSchool(api, {
      storageKey,
      keep: keptCopy,
      restore: (kept) => {
        const search = typeof kept.search === "string" ? kept.search.trim() : "";
        return { searchQuery: search, submittedSearch: search, filters: restoreFilters(keptRecord(kept.filters)) };
      },
    }),
  }));

  if (typeof window !== "undefined") {
    window.addEventListener("auth-user-logout", () => store.getState().resetFilters());
  }

  return store;
}
