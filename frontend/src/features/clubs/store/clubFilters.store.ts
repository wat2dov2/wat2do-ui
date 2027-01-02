/** The clubs directory's search and filters, kept while the reader visits a club and across visits (see directoryFilters.store). */

import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { createDirectoryFiltersStore } from "@/shared/store/directoryFilters.store";
import { keptNewlyAddedSince } from "@/shared/store/keptFilters";

/** Which clubs the directory lists: every club, the ones the reader follows, or the ones they manage. */
export type ClubScope = "all" | "followed" | "claimed";

const CLUB_SCOPES: readonly unknown[] = ["all", "followed", "claimed"] satisfies ClubScope[];

/** The least open positions the directory can be asked for, in the order the filter lists them (Tony, 2027-01-02). */
export const POSITION_MINIMUMS = [1, 3, 5, 10] as const;
export type PositionMinimum = (typeof POSITION_MINIMUMS)[number];

/** `value` when it is one of the filter's choices. */
export function positionMinimum(value: unknown): PositionMinimum | null {
  return POSITION_MINIMUMS.find((minimum) => minimum === value) ?? null;
}

export interface ClubFilters {
  activeTab: ClubScope;
  selectedCategories: string[];
  minEvents: number;
  /** Null lists clubs whatever they have open. */
  minPositions: PositionMinimum | null;
  addedSince: string | null;
}

export const useClubFiltersStore = createDirectoryFiltersStore<ClubFilters>({
  activeTab: "all",
  selectedCategories: [],
  minEvents: 0,
  minPositions: null,
  addedSince: null,
}, {
  storageKey: STORAGE_KEYS.CLUB_FILTERS,
  restoreFilters: (kept) => ({
    activeTab: CLUB_SCOPES.includes(kept.activeTab) ? kept.activeTab as ClubScope : "all",
    selectedCategories: Array.isArray(kept.selectedCategories)
      ? kept.selectedCategories.filter((category): category is string => typeof category === "string")
      : [],
    minEvents: typeof kept.minEvents === "number" && Number.isFinite(kept.minEvents) ? Math.max(0, Math.floor(kept.minEvents)) : 0,
    minPositions: positionMinimum(kept.minPositions),
    addedSince: keptNewlyAddedSince(kept.addedSince),
  }),
});
