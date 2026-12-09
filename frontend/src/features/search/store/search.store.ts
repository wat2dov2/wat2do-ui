/**
 * Search / Filter Store (Zustand)
 *
 * Single source of truth for filter state. App pages, command palette, and
 * EventsPageContainer share one client-side filter snapshot.
 *
 * Only filter *values* live here, with the events page's view (grid, map or
 * calendar), which a saved set of filters keeps too. Derived data (filtered
 * event list, filter option lists, filter counts) stays in useSearch where it
 * can depend on the events array passed in by the caller.
 *
 * Never use `useSearchStore()` without a selector - an unselected
 * subscription re-renders on every keystroke.
 */

import { startTransition } from "react";
import { create } from "zustand";
import type { EventBrowseView, FilterState } from "@/shared/types/filter.types";
import { DEFAULT_EVENT_VIEW } from "@/shared/constants/eventFilters";
import {
  EMPTY_FILTER_STATE,
  filterStateToStoreValues,
  type SearchStoreFilterValues,
} from "@/features/search/api/filterService";

/** Who changed the filters: only the reader's own changes count as a new query. */
export type FilterUpdateSource = "user" | "normalization" | "saved";

interface SearchStoreState extends SearchStoreFilterValues {
  queryRevision: number;
  view: EventBrowseView;
  /** The reader picked the view themselves; a saved set's view does not count. */
  viewPickedByReader: boolean;
  // Bulk operations
  setFilterState: (filters: FilterState, source?: FilterUpdateSource) => void;
  setView: (view: EventBrowseView, source?: FilterUpdateSource) => void;
  clearAllFilters: () => void;
}

const emptyFilters = filterStateToStoreValues(EMPTY_FILTER_STATE);

export const useSearchStore = create<SearchStoreState>((set) => ({
  ...emptyFilters,
  queryRevision: 0,
  view: DEFAULT_EVENT_VIEW,
  viewPickedByReader: false,
  setFilterState: (filters, source = "user") => set((state) => ({
    ...filterStateToStoreValues(filters), queryRevision: state.queryRevision + (source === "user" ? 1 : 0),
  })),
  // A view only changes how the same results show, so it is no new query.
  setView: (view, source = "user") => set((state) => ({
    view, viewPickedByReader: state.viewPickedByReader || source === "user",
  })),
  clearAllFilters: () => startTransition(() => set((state) => ({
    ...emptyFilters, queryRevision: state.queryRevision + 1,
  }))),
}));

// Listening to auth broadcasts
if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => {
    useSearchStore.getState().clearAllFilters();
  });
}
