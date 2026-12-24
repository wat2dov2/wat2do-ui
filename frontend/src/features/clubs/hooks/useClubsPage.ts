import { useCallback, useMemo } from "react";
import { useShallow } from "zustand/react/shallow";
import { useDiscoveryQueryTracking } from "@/shared/hooks/useDiscoveryQueryTracking";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { resolveSchool } from "@/shared/constants/schools";
import { useSavedClubsStore } from "@/features/clubs/store/savedClubs.store";
import { useClubFiltersStore, type ClubScope } from "@/features/clubs/store/clubFilters.store";
import { directoryFiltersChanged } from "@/shared/store/directoryFilters.store";
import { useKeptFilters } from "@/shared/store/keptFilters";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useQuery } from "@tanstack/react-query";
import { clubDirectoryQueryOptions } from "@/features/clubs/api/clubs.api";
import { filterClubs, sortClubsByEvents } from "@/features/clubs/api/clubService";
import type { PaginatedClubsResponse } from "@/features/clubs/api/clubs.api";
import { discoverySnapshotSeed } from "@/shared/api/discovery.api";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { nonClubKind } from "@/features/clubs/lib/nonClubHosts";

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
  const { searchQuery, submittedSearch, queryRevision, filters, setSearchQuery, submitSearch, clearSearch, setFilters, resetFilters } =
    useClubFiltersStore(useShallow((s) => s));
  const canReset = useClubFiltersStore(directoryFiltersChanged);
  const { activeTab, selectedCategories, minEvents, addedSince } = filters;

  const { club_categories: allCategories } = useAppConstants();

  const isSavedLoaded = useSavedClubsStore((s) => s.hasLoaded);

  const query = useQuery({
    ...clubDirectoryQueryOptions(resolvedSchoolFilter),
    ...discoverySnapshotSeed(initialDirectory),
  });
  // The directory lists student clubs; a reader trying campus events out finds the campus's and the student union's pages through their events.
  const nonClubs = useNonClubHosts(resolvedSchoolFilter);
  const listedClubs = useMemo(
    () => (query.data?.items ?? []).filter((club) => activeTab !== "all" || nonClubKind(club.id, nonClubs) === null),
    [query.data, activeTab, nonClubs],
  );
  const clubs = useMemo(() => sortClubsByEvents(filterClubs(listedClubs, {
    search: submittedSearch,
    categories: selectedCategories,
    minEvents,
    addedSince,
    ids: activeTab === "all" ? undefined : !isAuthenticated ? []
      : activeTab === "followed" ? savedClubIds : claimedClubIds,
  })), [listedClubs, submittedSearch, selectedCategories, minEvents, addedSince, activeTab, isAuthenticated, savedClubIds, claimedClubIds]);

  useDiscoveryQueryTracking({
    school: resolvedSchoolFilter,
    surface: "clubs",
    search_query: submittedSearch,
    filters: { categories: selectedCategories, minEvents, addedSince, tab: activeTab },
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
    appliedQueryKey: String(queryRevision),
    addedSince,
    setAddedSince: (value: string | null) => setFilters({ addedSince: value }),
    clearNew: () => setFilters({ addedSince: null }),
    minEvents,
    setMinEvents: (value: number) => setFilters({ minEvents: Number.isFinite(value) ? Math.max(0, Math.floor(value)) : 0 }),
    searchQuery,
    setSearchQuery,
    submitSearch,
    clearSearch,
    selectedCategories,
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
    canReset,
    resetFilters,
  };
}
