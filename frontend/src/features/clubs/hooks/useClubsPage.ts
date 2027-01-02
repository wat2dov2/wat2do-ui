import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useDiscoveryQueryTracking } from "@/shared/hooks/useDiscoveryQueryTracking";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { resolveSchool } from "@/shared/constants/schools";
import { useSavedClubsStore } from "@/features/clubs/store/savedClubs.store";
import { useClubFiltersStore, type ClubScope, type PositionMinimum } from "@/features/clubs/store/clubFilters.store";
import { directoryFiltersChanged } from "@/shared/store/directoryFilters.store";
import { useKeptFilters } from "@/shared/store/keptFilters";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useQuery } from "@tanstack/react-query";
import { clubDirectoryQueryOptions } from "@/features/clubs/api/clubs.api";
import { filterClubs, sortClubsByEvents, sortClubsByPositions } from "@/features/clubs/api/clubService";
import type { PaginatedClubsResponse } from "@/features/clubs/api/clubs.api";
import { discoverySnapshotSeed } from "@/shared/api/discovery.api";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { clubsInHostScope } from "@/features/clubs/lib/nonClubHosts";
import { EMPTY_FILTER_STATE, storeStatesToFilterState } from "@/features/search/api/filterService";
import { useSearchStore } from "@/features/search/store/search.store";
import { DEFAULT_HOST_SCOPE } from "@/shared/constants/eventFilters";
import type { Club, EventHostScope } from "@/shared/types";

/** Sets the host choice the clubs and events pages share, kept with the events page's filters. */
function setHostScope(hostScope: EventHostScope) {
  const store = useSearchStore.getState();
  store.setFilterState({ ...storeStatesToFilterState(store), hostScope });
}

/** Starts the events page over on `club`'s events, found by its name, whoever they are listed with. */
function searchEventsOf(club: Club) {
  const { hostScope, setFilterState } = useSearchStore.getState();
  setFilterState({ ...EMPTY_FILTER_STATE, searchQuery: club.club_name, hostScope });
}

interface UseClubsPageOptions {
  initialDirectory: PaginatedClubsResponse | null;
  initialSchool: string;
}

export function useClubsPage({
  initialDirectory,
  initialSchool,
}: UseClubsPageOptions) {
  const { isAuthenticated, clubs: claimedClubs } = useAuthState();
  const claimedClubIds = useMemo(() => claimedClubs.map((c) => c.id), [claimedClubs]);
  const savedClubIds = useSavedClubsStore(useShallow((s) => s.savedClubIds));
  const resolvedSchoolFilter = resolveSchool(initialSchool);
  // The search and filters outlive the page, so a club's "All clubs" link or Back finds them as they were,
  // and a reload or a later visit to this school's directory too.
  useKeptFilters(useClubFiltersStore, resolvedSchoolFilter);
  useKeptFilters(useSearchStore, resolvedSchoolFilter);
  const { searchQuery, submittedSearch, queryRevision, filters, setSearchQuery, submitSearch, clearSearch, setFilters, resetFilters } =
    useClubFiltersStore(useShallow((s) => s));
  const filtersChanged = useClubFiltersStore(directoryFiltersChanged);
  const { activeTab, selectedCategories, minEvents, minPositions, addedSince } = filters;

  const { club_categories: allCategories } = useAppConstants();

  const isSavedLoaded = useSavedClubsStore((s) => s.hasLoaded);

  const query = useQuery({
    ...clubDirectoryQueryOptions(resolvedSchoolFilter),
    ...discoverySnapshotSeed(initialDirectory),
  });
  // A reader trying campus events out chooses whose pages the directory lists, one choice with the events page's
  // (Tony, 2026-12-23). The clubs they follow or manage are listed whatever it is, so the choice shows for "all" alone.
  const nonClubs = useNonClubHosts(resolvedSchoolFilter);
  const { hostScope, hostScopeRevision } = useSearchStore(useShallow((s) => ({ hostScope: s.hostScope, hostScopeRevision: s.queryRevision })));
  const choosesHosts = nonClubs !== null && activeTab === "all";
  const listedClubs = useMemo(
    () => clubsInHostScope(query.data?.items ?? [], activeTab === "all" ? hostScope : "all", nonClubs),
    [query.data, activeTab, hostScope, nonClubs],
  );
  const clubs = useMemo(() => {
    const filtered = filterClubs(listedClubs, {
      search: submittedSearch,
      categories: selectedCategories,
      minEvents,
      minPositions,
      addedSince,
      ids: activeTab === "all" ? undefined : !isAuthenticated ? []
        : activeTab === "followed" ? savedClubIds : claimedClubIds,
    });
    return minPositions === null ? sortClubsByEvents(filtered) : sortClubsByPositions(filtered);
  }, [listedClubs, submittedSearch, selectedCategories, minEvents, minPositions, addedSince, activeTab, isAuthenticated, savedClubIds, claimedClubIds]);

  useDiscoveryQueryTracking({
    school: resolvedSchoolFilter,
    surface: "clubs",
    search_query: submittedSearch,
    filters: { categories: selectedCategories, minEvents, minPositions, addedSince, tab: activeTab },
  }, queryRevision);

  const toggleCategory = useCallback((category: string) => {
    setFilters(({ selectedCategories: current }) => ({
      selectedCategories: current.includes(category)
        ? current.filter((c) => c !== category)
        : [...current, category],
    }));
  }, [setFilters]);

  return {
    // Moves only with the reader's own query, never when kept filters come back.
    appliedQueryKey: choosesHosts ? `${queryRevision}-${hostScopeRevision}` : String(queryRevision),
    /** Whose pages the directory lists; null for a reader with no such choice, who sees every host as a club. */
    hostScope: choosesHosts ? hostScope : null,
    setHostScope,
    addedSince,
    setAddedSince: (value: string | null) => setFilters({ addedSince: value }),
    clearNew: () => setFilters({ addedSince: null }),
    minEvents,
    setMinEvents: (value: number) => setFilters({ minEvents: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0 }),
    minPositions,
    setMinPositions: (value: PositionMinimum | null) => setFilters({ minPositions: value }),
    searchQuery,
    setSearchQuery,
    submitSearch,
    clearSearch,
    selectedCategories,
    /** The clubs the directory lists before its search and filters. */
    listedClubs,
    clubs,
    allCategories,
    isLoading: query.isLoading || (isAuthenticated && activeTab === "followed" && !isSavedLoaded),
    isError: query.isLoadingError,
    refresh: () => void query.refetch(),
    toggleCategory,
    totalItems: clubs.length,
    /** When the school's directory was read. */
    updatedAtMs: query.data?.generated_at ?? null,
    activeTab,
    setActiveTab: (value: ClubScope) => setFilters({ activeTab: value }),
    canReset: filtersChanged || (choosesHosts && hostScope !== DEFAULT_HOST_SCOPE),
    resetFilters: () => {
      resetFilters();
      if (choosesHosts) setHostScope(DEFAULT_HOST_SCOPE);
    },
    nonClubs,
    searchEventsOf,
  };
}
