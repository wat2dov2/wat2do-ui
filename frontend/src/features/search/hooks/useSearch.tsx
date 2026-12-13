import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFilterState } from "@/features/search/hooks/useFilterState";
import { buildLocationOptions, filterEvents, sortEvents } from "@/features/search/api/searchService";
import { getFilterCounts } from "@/shared/utils/filter";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { availableDays, getEventFilterCategories } from "@/shared/constants/eventFilters";
import { translateCategory } from "@/shared/utils/event";
import type { Event } from "@/shared/types";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useCampusClubIds } from "@/features/clubs/hooks/useCampusClubs";
import {
  resolveCampusSeasonFilters,
  resolveVarsityGamesFilter,
  type FeedFilterAvailability,
} from "@/features/search/api/filterService";

/**
 * Search/filter orchestration: useFilterState for store state, searchService for logic.
 * UI expand/collapse state lives in components.
 */
interface UseSearchOptions {
  events: Event[];
  /** What `school`'s whole feed offers the filter row; null until the feed (or its first screen) is here. */
  availability: FeedFilterAvailability | null;
  goingEventIds: number[];
  goingCounts: Readonly<Record<string, { going_count: number }>> | null;
  school: string;
  currentTimeMs: number | null;
  /** Also list what every filter but the location keeps (`anyLocationEvents`). */
  withAnyLocation?: boolean;
}

export function useSearch({
  events,
  availability,
  goingEventIds,
  goingCounts,
  school,
  currentTimeMs,
  withAnyLocation = false,
}: UseSearchOptions) {
  const { getSchoolTimezone, schoolBySlug } = useSchoolDirectory();
  const { t, i18n } = useTranslation();
  const { event_categories: eventCategories } = useAppConstants();

  const filterState = useFilterState();
  // Only a reader trying campus events out can leave the campus's events out; for anyone else Clubs only keeps everything.
  const campusClubIds = useCampusClubIds(school);
  const clubsOnly = filterState.clubsOnly && campusClubIds !== null;
  const varsityGames = useMemo(
    () => resolveVarsityGamesFilter(availability, currentTimeMs, filterState.sportsGame),
    [availability, currentTimeMs, filterState.sportsGame],
  );
  const schoolRecord = schoolBySlug.get(school);
  const language = i18n.resolvedLanguage ?? i18n.language;
  const campusSeasons = useMemo(
    () => resolveCampusSeasonFilters(schoolRecord, currentTimeMs, language, filterState.campusSeasonIds, availability),
    [schoolRecord, currentTimeMs, language, filterState.campusSeasonIds, availability],
  );
  const { setCampusSeasonIds, setSportsGame } = filterState;
  useEffect(() => {
    if (campusSeasons.ready && campusSeasons.selectedIds.length !== filterState.campusSeasonIds.length) {
      setCampusSeasonIds(campusSeasons.selectedIds, "normalization");
    }
  }, [campusSeasons, filterState.campusSeasonIds, setCampusSeasonIds]);
  useEffect(() => {
    if (varsityGames.ready && filterState.sportsGame && !varsityGames.available) {
      setSportsGame(false, "normalization");
    }
  }, [varsityGames, filterState.sportsGame, setSportsGame]);

  const searchFilters = useMemo(() => ({
    searchQuery: filterState.searchQuery,
    goingFilter: filterState.goingFilter,
    hasFoodFilter: filterState.hasFoodFilter,
    employersOnCampus: filterState.employersOnCampus,
    freeFoodOnCampus: filterState.freeFoodOnCampus,
    competitions: filterState.competitions,
    featured: filterState.featured,
    sportsGame: varsityGames.selected,
    recurring: filterState.recurring,
    clubsOnly,
    campusClubIds,
    campusSeasonIds: campusSeasons.selectedIds,
    campusSeasonOptions: campusSeasons.options,
    selectedDays: filterState.selectedDays,
    minPrice: filterState.minPrice,
    maxPrice: filterState.maxPrice,
    minGoing: filterState.minGoing,
    selectedLocations: filterState.selectedLocations,
    selectedFoods: filterState.selectedFoods,
    selectedCategories: filterState.selectedCategories,
    registration: filterState.registration,
    goingEventIds,
    selectedClubs: filterState.selectedClubs,
    addedSince: filterState.addedSince,
    dateFilter: filterState.dateFilter,
    customDate: filterState.customDate,
    startFrom: filterState.startFrom,
    startNowMs: currentTimeMs,
  }), [
    filterState.searchQuery,
    filterState.hasFoodFilter,
    filterState.employersOnCampus,
    filterState.freeFoodOnCampus,
    filterState.competitions,
    filterState.featured,
    varsityGames.selected,
    filterState.recurring,
    clubsOnly,
    campusClubIds,
    campusSeasons.selectedIds,
    campusSeasons.options,
    filterState.selectedDays,
    filterState.minPrice,
    filterState.maxPrice,
    filterState.minGoing,
    filterState.selectedLocations,
    filterState.selectedFoods,
    filterState.selectedCategories,
    filterState.registration,
    filterState.goingFilter,
    goingEventIds,
    filterState.selectedClubs,
    filterState.addedSince,
    filterState.dateFilter,
    filterState.customDate,
    filterState.startFrom,
    currentTimeMs,
  ]);

  const filteredEvents = useMemo(
    () => sortEvents(filterEvents(events, searchFilters, getSchoolTimezone, goingCounts ?? {}), { sortBy: filterState.sortBy, sortOrder: filterState.sortOrder }),
    [events, searchFilters, getSchoolTimezone, goingCounts, filterState.sortBy, filterState.sortOrder],
  );

  // Every filter but the location: the places a map beside the list offers to pick (null unless asked for).
  const anyLocationEvents = useMemo(() => {
    if (!withAnyLocation) return null;
    if (searchFilters.selectedLocations.length === 0) return filteredEvents;
    return filterEvents(events, { ...searchFilters, selectedLocations: [] }, getSchoolTimezone, goingCounts ?? {});
  }, [withAnyLocation, events, searchFilters, getSchoolTimezone, goingCounts, filteredEvents]);

  const filterCount = getFilterCounts({ ...filterState, sportsGame: varsityGames.selected, clubsOnly, campusSeasonIds: campusSeasons.selectedIds });

  // The places of the school's events still on, for the location filter.
  const locationOptions = useMemo(
    () => buildLocationOptions(events, currentTimeMs, filterState.selectedLocations, school),
    [events, currentTimeMs, filterState.selectedLocations, school],
  );

  const categoryOptions = useMemo(
    () =>
      getEventFilterCategories(eventCategories).map((cat) => ({
        id: cat,
        label: translateCategory(cat, t),
      })),
    [eventCategories, t],
  );

  const dayOptions = useMemo(
    () =>
      availableDays.map((day) => {
        const key = `days.${day.toLowerCase()}`;
        const translated = t(key);
        return {
          id: day,
          label: translated !== key ? translated : day,
        };
      }),
    [t],
  );

  return {
    ...filterState,
    sportsGame: varsityGames.selected,
    sportsGameAvailable: varsityGames.available,
    clubsOnly,
    /** The school's campus clubs while the reader tries campus events out, else null (`useCampusClubIds`). */
    campusClubIds,
    campusSeasonIds: campusSeasons.selectedIds,
    campusSeasonOptions: campusSeasons.options,
    categoryOptions,
    locationOptions,
    dayOptions,
    filteredEvents,
    anyLocationEvents,
    filterCount,
    startNowMs: currentTimeMs,
  };
}
