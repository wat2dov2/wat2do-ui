import { useEffect, useLayoutEffect, useState } from "react";
import { useSearchParams } from "next/navigation";
import { positionMinimum, useClubFiltersStore } from "@/features/clubs/store/clubFilters.store";
import { QP } from "@/shared/constants/queryParams";
import { setQueryParam } from "@/shared/utils/url";

/**
 * Keeps the open positions filter in the address (`/clubs?positions=3`), so an
 * address the reader copies opens the directory on the same clubs for anybody.
 * A link that asks for something else than the filters kept here starts the
 * search and filters over with it alone, before the page paints; a reload asks
 * for what is kept, so the other filters stay. Called after `useClubsPage`,
 * which puts the kept filters back first.
 */
export function usePositionsInAddress() {
  const inAddress = useSearchParams().get(QP.MIN_POSITIONS);
  // What the page was opened with; from then on the filter decides what the address says.
  const [opened] = useState(inAddress);
  const minPositions = useClubFiltersStore((state) => state.filters.minPositions);

  useLayoutEffect(() => {
    const asked = positionMinimum(Number(opened));
    const { filters, defaultFilters, searchFor } = useClubFiltersStore.getState();
    if (asked !== null && asked !== filters.minPositions) searchFor("", { ...defaultFilters, minPositions: asked });
  }, [opened]);

  useEffect(() => {
    // Read here, since the link above may have set it after this render.
    const { filters } = useClubFiltersStore.getState();
    setQueryParam(QP.MIN_POSITIONS, filters.minPositions === null ? null : String(filters.minPositions));
  }, [inAddress, minPositions]);
}
