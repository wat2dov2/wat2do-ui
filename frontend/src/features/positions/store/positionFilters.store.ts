/** The positions directory's search and filters, kept while the reader visits a club and across visits (see directoryFilters.store). */

import type { PositionType } from "@/shared/types";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { POSITION_TYPES } from "@/features/positions/api/positions.api";
import { createDirectoryFiltersStore } from "@/shared/store/directoryFilters.store";
import { keptNewlyAddedSince } from "@/shared/store/keptFilters";

export interface PositionFilters {
  positionType: PositionType | "all";
  addedSince: string | null;
  /** The closed positions instead of the open ones. */
  past: boolean;
}

export const NO_POSITION_FILTERS: PositionFilters = { positionType: "all", addedSince: null, past: false };

export const usePositionFiltersStore = createDirectoryFiltersStore<PositionFilters>(NO_POSITION_FILTERS, {
  storageKey: STORAGE_KEYS.POSITION_FILTERS,
  restoreFilters: (kept) => ({
    positionType: (POSITION_TYPES as readonly unknown[]).includes(kept.positionType) ? kept.positionType as PositionType : "all",
    addedSince: keptNewlyAddedSince(kept.addedSince),
    past: kept.past === true,
  }),
});
