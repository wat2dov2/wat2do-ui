/**
 * Search / Filter Store (Zustand)
 *
 * Single source of truth for filter state. App pages, command palette, and
 * EventsPageContainer share one client-side filter snapshot.
 *
 * Only filter *values* live here, with the events page's view (grid, map or
 * calendar). Derived data (filtered event list, filter option lists, filter
 * counts) stays in useSearch where it can depend on the events array passed in
 * by the caller.
 *
 * The search and filters (not the view, which opens on the default each visit)
 * are kept per school in this browser (keptFilters), so a reload or a later
 * visit finds them as the reader left them, until they reset them.
 *
 * Never use `useSearchStore()` without a selector - an unselected
 * subscription re-renders on every keystroke.
 */

import { startTransition } from "react";
import { create } from "zustand";
import type { EventBrowseView, FilterState } from "@/shared/types/filter.types";
import { DEFAULT_EVENT_VIEW } from "@/shared/constants/eventFilters";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { keepFiltersPerSchool, keptNewlyAddedSince } from "@/shared/store/keptFilters";
import {
  EMPTY_FILTER_STATE,
  filterStateToStoreValues,
  isSameFilterState,
  normalizeFilterState,
  storeStatesToFilterState,
  type SearchStoreFilterValues,
} from "@/features/search/api/filterService";

/** Who changed the filters: only the reader's own changes count as a new query. */
export type FilterUpdateSource = "user" | "normalization";

interface SearchStoreState extends SearchStoreFilterValues {
  queryRevision: number;
  view: EventBrowseView;
  // Bulk operations
  setFilterState: (filters: FilterState, source?: FilterUpdateSource) => void;
  setView: (view: EventBrowseView) => void;
  /** Starts the search, filters and sort over, and forgets the kept copy. */
  resetFilters: () => void;
  /** Keeps the search and filters for `school` (useKeptFilters). */
  keepFor: (school: string) => void;
}

const emptyFilters = filterStateToStoreValues(EMPTY_FILTER_STATE);

/** Whether the events page shows anything but the default list: a search, a filter or another sort. */
export function eventFiltersChanged(state: SearchStoreFilterValues): boolean {
  return !isSameFilterState(storeStatesToFilterState(state), EMPTY_FILTER_STATE);
}

export const useSearchStore = create<SearchStoreState>((set, _get, api) => ({
  ...emptyFilters,
  queryRevision: 0,
  view: DEFAULT_EVENT_VIEW,
  setFilterState: (filters, source = "user") => set((state) => ({
    ...filterStateToStoreValues(filters), queryRevision: state.queryRevision + (source === "user" ? 1 : 0),
  })),
  // A view only changes how the same results show, so it is no new query.
  setView: (view) => set({ view }),
  resetFilters: () => startTransition(() => set((state) => ({
    ...emptyFilters, queryRevision: state.queryRevision + 1,
  }))),
  keepFor: keepFiltersPerSchool(api, {
    storageKey: STORAGE_KEYS.EVENT_FILTERS,
    keep: (state) => eventFiltersChanged(state) ? storeStatesToFilterState(state) : null,
    restore: (kept) => filterStateToStoreValues({
      ...normalizeFilterState(kept),
      addedSince: keptNewlyAddedSince(kept.addedSince) ?? "",
    }),
  }),
}));

// Listening to auth broadcasts
if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => {
    useSearchStore.getState().resetFilters();
  });
}
