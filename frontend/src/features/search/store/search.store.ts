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
 * The search, filters and view are kept per school in this browser
 * (keptFilters), so a reload or a later visit finds them as the reader left
 * them (Tony, 2026-12-12: "view should be saved"). Reset starts the search and
 * filters over and leaves the view, which is how the results show, not which
 * ones; signing out forgets all of it.
 *
 * Never use `useSearchStore()` without a selector - an unselected
 * subscription re-renders on every keystroke.
 */

import { startTransition } from "react";
import { create } from "zustand";
import { loadUserProfile } from "@/features/auth/api/userRepository";
import type { EventBrowseView, EventHostScope, FilterState } from "@/shared/types/filter.types";
import { DEFAULT_EVENT_VIEW, isEventBrowseView } from "@/shared/constants/eventFilters";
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
  /** Starts the search, filters and sort over, and forgets them in the kept copy; the view stays, and stays kept. */
  resetFilters: () => void;
  /** Keeps the search, filters and view for `school` (useKeptFilters). */
  keepFor: (school: string) => void;
}

const emptyFilters = filterStateToStoreValues(EMPTY_FILTER_STATE);

/** Whether the events page shows anything but the default list: a search, a filter or another sort. */
export function eventFiltersChanged(state: SearchStoreFilterValues): boolean {
  return !isSameFilterState(storeStatesToFilterState(state), EMPTY_FILTER_STATE);
}

/** A kept view as it comes back: one of the page's views, else nothing. */
function keptView(kept: Record<string, unknown>): { view: EventBrowseView } | null {
  return isEventBrowseView(kept.view) ? { view: kept.view } : null;
}

/**
 * The host choice in a copy kept while it was an on/off Clubs only chip (until
 * 2026-12-23): off meant everyone's events. Every copy recorded an off, so only
 * an account that had the chip (trying campus events out) can have chosen it.
 */
function keptClubsOnlyChip(kept: Record<string, unknown>): { hostScope?: EventHostScope } {
  const chosenOff = kept.hostScope === undefined && kept.clubsOnly === false && loadUserProfile()?.campusEvents === true;
  return chosenOff ? { hostScope: "all" } : {};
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
  // One copy per school: the filters' values when they differ from the defaults, and `view` when it does.
  keepFor: keepFiltersPerSchool(api, {
    storageKey: STORAGE_KEYS.EVENT_FILTERS,
    keep: (state) => {
      // The list an email's link opened lasts that visit alone.
      const lasting = { ...state, emailedEventIds: [] };
      const kept = {
        ...(eventFiltersChanged(lasting) ? storeStatesToFilterState(lasting) : {}),
        ...(state.view !== DEFAULT_EVENT_VIEW ? { view: state.view } : {}),
      };
      return Object.keys(kept).length > 0 ? kept : null;
    },
    restore: (kept) => ({
      ...filterStateToStoreValues({
        ...normalizeFilterState(kept),
        ...keptClubsOnlyChip(kept),
        addedSince: keptNewlyAddedSince(kept.addedSince) ?? "",
      }),
      view: keptView(kept)?.view ?? DEFAULT_EVENT_VIEW,
    }),
    // A poster's link or a landing preview filters, but the reader's view still comes back.
    restoreView: keptView,
  }),
}));

// Signing out starts the search, filters and view over (keepFiltersPerSchool forgets their kept copies).
if (typeof window !== "undefined") {
  window.addEventListener("auth-user-logout", () => {
    startTransition(() => useSearchStore.setState((state) => ({
      ...emptyFilters, view: DEFAULT_EVENT_VIEW, queryRevision: state.queryRevision + 1,
    })));
  });
}
