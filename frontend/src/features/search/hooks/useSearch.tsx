import { useEffect, useMemo } from "react";
import { useTranslation } from "react-i18next";
import { useFilterState } from "@/features/search/hooks/useFilterState";
import { buildClubOptions, buildLocationOptions, filterEvents, isInHostChoice, sortEvents } from "@/features/search/api/searchService";
import { getFilterCounts } from "@/shared/utils/filter";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { availableDays, getEventFilterCategories } from "@/shared/constants/eventFilters";
import { translateCategory } from "@/shared/utils/event";
import type { Event } from "@/shared/types";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { resolveHostScope } from "@/features/clubs/lib/nonClubHosts";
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
}

export function useSearch({
  events,
  availability,
  goingEventIds,
  goingCounts,
  school,
  currentTimeMs,
}: UseSearchOptions) {
  const { getSchoolTimezone, schoolBySlug } = useSchoolDirectory();
  const { t, i18n } = useTranslation();
  const pageClock = usePageClock();
  const { event_categories: eventCategories } = useAppConstants();

  const filterState = useFilterState();
  // Null but for a reader trying campus events out: to anyone else every host is a club, so the host choice keeps everything.
  const nonClubs = useNonClubHosts(school);
  const varsityGames = useMemo(
    () => resolveVarsityGamesFilter(availability, currentTimeMs, filterState.sportsGame),
    [availability, currentTimeMs, filterState.sportsGame],
  );
  const hostScope = resolveHostScope(filterState.hostScope, varsityGames.selected);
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

  const filteredEvents = useMemo(() => {
    const filtered = filterEvents(events, {
      searchQuery: filterState.searchQuery,
      goingFilter: filterState.goingFilter,
      hasFoodFilter: filterState.hasFoodFilter,
      employersOnCampus: filterState.employersOnCampus,
      freeFoodOnCampus: filterState.freeFoodOnCampus,
      competitions: filterState.competitions,
      featured: filterState.featured,
      sportsGame: varsityGames.selected,
      recurring: filterState.recurring,
      hostScope,
      nonClubs,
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
      emailedEventIds: filterState.emailedEventIds,
      dateFilter: filterState.dateFilter,
      customDate: filterState.customDate,
      customDateEnd: filterState.customDateEnd,
      startFrom: filterState.startFrom,
      startNowMs: currentTimeMs,
    }, getSchoolTimezone, goingCounts ?? {});
    return sortEvents(filtered, { sortBy: filterState.sortBy, sortOrder: filterState.sortOrder }, pageClock());
  }, [
    events,
    getSchoolTimezone,
    filterState.searchQuery,
    filterState.hasFoodFilter,
    filterState.employersOnCampus,
    filterState.freeFoodOnCampus,
    filterState.competitions,
    filterState.featured,
    varsityGames.selected,
    filterState.recurring,
    hostScope,
    nonClubs,
    campusSeasons.selectedIds,
    campusSeasons.options,
    filterState.selectedDays,
    filterState.minPrice,
    filterState.maxPrice,
    filterState.minGoing,
    goingCounts,
    filterState.selectedLocations,
    filterState.selectedFoods,
    filterState.selectedCategories,
    filterState.registration,
    filterState.goingFilter,
    goingEventIds,
    filterState.sortBy,
    filterState.sortOrder,
    filterState.selectedClubs,
    filterState.addedSince,
    filterState.emailedEventIds,
    filterState.dateFilter,
    filterState.customDate,
    filterState.customDateEnd,
    filterState.startFrom,
    currentTimeMs,
    pageClock,
  ]);

  const filterCount = getFilterCounts({ ...filterState, sportsGame: varsityGames.selected, campusSeasonIds: campusSeasons.selectedIds });

  // The school's events the host choice lists: the location and club filters offer their places and clubs.
  const hostEvents = useMemo(
    () => {
      const hostChoice = { emailedEventIds: filterState.emailedEventIds, hostScope, nonClubs };
      return events.filter(event => isInHostChoice(event, hostChoice));
    },
    [events, filterState.emailedEventIds, hostScope, nonClubs],
  );
  const locationOptions = useMemo(
    () => buildLocationOptions(hostEvents, currentTimeMs, filterState.selectedLocations, school),
    [hostEvents, currentTimeMs, filterState.selectedLocations, school],
  );
  const clubOptions = useMemo(
    () => buildClubOptions(hostEvents, currentTimeMs, filterState.selectedClubs),
    [hostEvents, currentTimeMs, filterState.selectedClubs],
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
    /** The host choice the page applies and shows, which the varsity games chip can widen (`resolveHostScope`). */
    hostScope,
    /** The school's hosts that are not clubs while the reader tries campus events out, else null (`useNonClubHosts`). */
    nonClubs,
    campusSeasonIds: campusSeasons.selectedIds,
    campusSeasonOptions: campusSeasons.options,
    categoryOptions,
    locationOptions,
    clubOptions,
    dayOptions,
    filteredEvents,
    filterCount,
    startNowMs: currentTimeMs,
  };
}
