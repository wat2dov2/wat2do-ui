import { useMemo, useState } from "react";
import { useShallow } from "zustand/react/shallow";
import { useQuery } from "@tanstack/react-query";
import type { PaginatedPositionsResponse } from "@/features/positions/api/positions.api";
import { pastPositionsQueryOptions, positionDirectoryQueryOptions } from "@/features/positions/api/positions.api";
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

const NO_POSITIONS: Position[] = [];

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
  const { positionType, addedSince, past } = filters;
  const [selectedPositionId, setSelectedPositionId] = useState<number | null>(null);
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const query = useQuery({
    ...positionDirectoryQueryOptions(school),
    ...discoverySnapshotSeed(initialDirectory),
  });
  // The snapshot holds the open positions; the closed ones are read once the reader asks for them.
  const pastQuery = useQuery({
    ...pastPositionsQueryOptions(school),
    enabled: past,
  });
  const listQuery = past ? pastQuery : query;
  const listed = (past ? pastQuery.data : query.data?.items) ?? NO_POSITIONS;
  const positions = useMemo(
    () => filterPositions(listed, {
      search: submittedSearch,
      positionType,
      addedSince,
      past,
    }, getSchoolTimezone(school), pageClock()),
    [listed, submittedSearch, positionType, addedSince, past, getSchoolTimezone, school, pageClock],
  );
  const selectedPosition = listed.find(position => position.id === selectedPositionId) ?? null;
  const total = positions.length;
  // Of every open position, since selecting it clears the filters.
  const latestAddedPosition = useMemo(
    () => query.data
      ? newestAnnouncedPosition(
        filterPositions(query.data.items, { search: "", ...NO_POSITION_FILTERS }, getSchoolTimezone(school), pageClock()),
        query.data.generated_at,
      )
      : null,
    [query.data, getSchoolTimezone, school, pageClock],
  );

  useDiscoveryQueryTracking({
    school,
    surface: "positions",
    search_query: submittedSearch,
    filters: { positionType, addedSince, past },
  }, queryRevision);

  return {
    // Moves only with the reader's own query, never when kept filters come back.
    appliedQueryKey: String(queryRevision),
    /** The school's positions the list is cut from; the past ones come with the open ones. */
    listed,
    positions,
    total,
    latestAddedPosition,
    /** Whether the open positions, which name the newest one, have been read. */
    latestAddedKnown: Boolean(query.data),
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
    past,
    setPast: (value: boolean) => setFilters({ past: value }),
    canReset,
    resetFilters,
    selectedPosition,
    openPosition: (position: Position) => setSelectedPositionId(position.id),
    closePosition: () => setSelectedPositionId(null),
    isLoading: listQuery.isLoading,
    isError: listQuery.isLoadingError,
    /** Without the school's positions there is nothing to filter; the past ones loading or failing leaves a way back. */
    filtersDisabled: query.isLoading || query.isLoadingError,
    retry: () => void listQuery.refetch(),
  };
}
