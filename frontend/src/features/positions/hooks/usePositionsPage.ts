import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useQuery } from "@tanstack/react-query";
import type { PaginatedPositionsResponse } from "@/features/positions/api/positions.api";
import { positionDirectoryQueryOptions } from "@/features/positions/api/positions.api";
import { useDiscoveryQueryTracking } from "@/shared/hooks/useDiscoveryQueryTracking";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { resolveSchool } from "@/shared/constants/schools";
import { filterPositions, newestAnnouncedPosition } from "@/features/positions/api/positionService";
import type { Position } from "@/shared/types";
import { discoverySnapshotSeed } from "@/shared/api/discovery.api";
import { NO_POSITION_FILTERS, usePositionFiltersStore, type PositionFilters } from "@/features/positions/store/positionFilters.store";
import { directoryFiltersChanged } from "@/shared/store/directoryFilters.store";
import { useKeptFilters } from "@/shared/store/keptFilters";

interface UsePositionsPageOptions {
  initialDirectory: PaginatedPositionsResponse | null;
  initialSchool: string;
}

export function usePositionsPage({
  initialDirectory,
  initialSchool,
}: UsePositionsPageOptions) {
  const school = resolveSchool(initialSchool);
  // The search and filters outlive the page, so coming Back from a club finds them as they were,
  // and a reload or a later visit to this school's directory too.
  useKeptFilters(usePositionFiltersStore, school);
  const { searchQuery, submittedSearch, queryRevision, filters, setSearchQuery, submitSearch, clearSearch, searchFor, setFilters, resetFilters } =
    usePositionFiltersStore(useShallow((s) => s));
  const canReset = usePositionFiltersStore(directoryFiltersChanged);
  const { positionType, addedSince } = filters;
  const [selectedPositionId, setSelectedPositionId] = useState<number | null>(null);
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const query = useQuery({
    ...positionDirectoryQueryOptions(school),
    ...discoverySnapshotSeed(initialDirectory),
  });
  const positions = useMemo(
    () => filterPositions(query.data?.items ?? [], {
      search: submittedSearch,
      positionType,
      addedSince,
    }, getSchoolTimezone(school), pageClock()),
    [query.data, submittedSearch, positionType, addedSince, getSchoolTimezone, school, pageClock],
  );
  const selectedPosition = query.data?.items.find(position => position.id === selectedPositionId) ?? null;
  const total = positions.length;
  // Of every open position, since selecting it clears the filters.
  const latestAddedPosition = useMemo(
    () => query.data
      ? newestAnnouncedPosition(
        filterPositions(query.data.items, { search: "", positionType: "all", addedSince: null }, getSchoolTimezone(school), pageClock()),
        query.data.generated_at,
      )
      : null,
    [query.data, getSchoolTimezone, school, pageClock],
  );

  useDiscoveryQueryTracking({
    school,
    surface: "positions",
    search_query: submittedSearch,
    filters: { positionType, addedSince },
  }, queryRevision);

  return {
    // Moves only with the reader's own query, never when kept filters come back.
    appliedQueryKey: String(queryRevision),
    positions,
    total,
    latestAddedPosition,
    /** When the school's positions were read. */
    updatedAtMs: query.data?.generated_at ?? null,
    searchLatest: () => {
      if (!latestAddedPosition) return;
      searchFor(latestAddedPosition.title, NO_POSITION_FILTERS);
    },
    searchQuery,
    setSearchQuery,
    submitSearch,
    clearSearch,
    positionType,
    setPositionType: (value: PositionFilters["positionType"]) => setFilters({ positionType: value }),
    addedSince,
    setAddedSince: (value: string | null) => setFilters({ addedSince: value }),
    clearNew: () => setFilters({ addedSince: null }),
    canReset,
    resetFilters,
    selectedPosition,
    openPosition: (position: Position) => setSelectedPositionId(position.id),
    closePosition: () => setSelectedPositionId(null),
    isLoading: query.isLoading,
    isError: query.isLoadingError,
    retry: () => void query.refetch(),
  };
}
