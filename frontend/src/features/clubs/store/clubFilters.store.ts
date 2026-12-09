/** The clubs directory's search and filters, kept while the reader visits a club and across visits (see directoryFilters.store). */

import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { createDirectoryFiltersStore } from "@/shared/store/directoryFilters.store";
import { keptNewlyAddedSince } from "@/shared/store/keptFilters";

/** Which clubs the directory lists: every club, the ones the reader follows, or the ones they manage. */
export type ClubScope = "all" | "followed" | "claimed";

const CLUB_SCOPES: readonly unknown[] = ["all", "followed", "claimed"] satisfies ClubScope[];

export interface ClubFilters {
  activeTab: ClubScope;
  selectedCategories: string[];
  minEvents: number;
  addedSince: string | null;
}

export const useClubFiltersStore = createDirectoryFiltersStore<ClubFilters>({
  activeTab: "all",
  selectedCategories: [],
  minEvents: 0,
  addedSince: null,
}, {
  storageKey: STORAGE_KEYS.CLUB_FILTERS,
  restoreFilters: (kept) => ({
    activeTab: CLUB_SCOPES.includes(kept.activeTab) ? kept.activeTab as ClubScope : "all",
    selectedCategories: Array.isArray(kept.selectedCategories)
      ? kept.selectedCategories.filter((category): category is string => typeof category === "string")
      : [],
    minEvents: typeof kept.minEvents === "number" && Number.isFinite(kept.minEvents) ? Math.max(0, Math.floor(kept.minEvents)) : 0,
    addedSince: keptNewlyAddedSince(kept.addedSince),
  }),
});
