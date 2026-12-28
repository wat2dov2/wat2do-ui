"use client";

import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useShallow } from "zustand/react/shallow";
import { useRequestSchool } from "@/app/client-providers";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { EventHighlightSectionsSkeleton } from "@/features/events/components/EventHighlightSections";
import { EVENT_MAP_VIEW_CLASS, EventsBrowseViews } from "@/features/events/components/EventsBrowseViews";
import { EventsPageHeader } from "@/features/events/components/EventsPageHeader";
import { buildEventHighlights } from "@/features/events/lib/eventHighlights";
import { useCurrentTime } from "@/features/events/hooks/useGoingEvents";
import { ClubList } from "@/features/clubs/components/ClubList";
import { ClubsPageHeader, type ClubsHeaderState } from "@/features/clubs/components/ClubsPageHeader";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { useClubFiltersStore } from "@/features/clubs/store/clubFilters.store";
import { PositionListSkeleton } from "@/features/positions/components/PositionList";
import { PositionsPageHeader, type PositionsHeaderState } from "@/features/positions/components/PositionsPageHeader";
import { usePositionFiltersStore } from "@/features/positions/store/positionFilters.store";
import { useSearch, useSearchStore } from "@/features/search";
import { feedFilterAvailability, resolveCampusSeasonFilters } from "@/features/search/api/filterService";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { useAppConstants } from "@/shared/hooks/useAppConstants";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { directoryFiltersChanged } from "@/shared/store/directoryFilters.store";
import { useKeptFilters } from "@/shared/store/keptFilters";
import type { Event } from "@/shared/types";

const ignore = () => {};
const NO_EVENTS: Event[] = [];
const NO_IDS: number[] = [];

/*
 * Route fallbacks render each list page's own header and its own loading grid,
 * so the page that replaces them keeps every box in place. Controls start at
 * the values the page itself starts with (the search, filters and view the
 * reader left, kept in their stores and put back here as on the page), and no feed
 * request is made here.
 */

function EventsLoading() {
  const { t, i18n } = useTranslation();
  const school = useRequestSchool();
  useKeptFilters(useSearchStore, school);
  const { schoolBySlug } = useSchoolDirectory();
  // Season chips are decided by the day, so the server's clock gives the same row the browser's will.
  const pageClock = usePageClock();
  const currentTimeMs = useCurrentTime() ?? pageClock();
  // A feed this visit already holds decides the same chips the page will show; nothing is fetched here.
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: false });
  const availability = useMemo(() => feed ? feedFilterAvailability(feed.items, school) : null, [feed, school]);
  const search = useSearch({
    events: feed?.items ?? NO_EVENTS,
    availability,
    goingEventIds: NO_IDS,
    goingCounts: null,
    school,
    currentTimeMs,
  });
  // Without a feed, the calendar still decides most season chips; chips that need the feed's events
  // (varsity games, exam de-stress) can only follow it.
  const campusSeasonOptions = feed ? search.campusSeasonOptions : resolveCampusSeasonFilters(
    schoolBySlug.get(school), currentTimeMs, i18n.resolvedLanguage ?? i18n.language, [], feedFilterAvailability(NO_EVENTS, school),
  ).options;
  // A feed and directory this visit already holds decide which highlights hold places.
  const highlights = useMemo(() => feed ? buildEventHighlights(feed.items, currentTimeMs) : null, [feed, currentTimeMs]);
  // The view the page will open on: the one the reader left it in (kept per school), else the default.
  const view = useSearchStore((state) => state.view);
  return (
    <>
      <EventHighlightSectionsSkeleton highlights={highlights} />
      <EventsPageHeader
        filters={{ ...search, campusSeasonOptions }}
        school={school}
        view={view}
        onViewChange={ignore}
        count={null}
        updatedAtMs={null}
        placeholder
        latest={null}
        disabled
        eventStatsReady={false}
        goingEventsReady={false}
      />
      <Stack
        as="main"
        className={cn("relative z-10 w-full", view === "map" && EVENT_MAP_VIEW_CLASS)}
        role="main"
        aria-label={t("search.ariaLabel")}
      >
        <EventsBrowseViews view={view} school={school} events={NO_EVENTS} eventStats={null} isLoading onEventClick={ignore} />
      </Stack>
    </>
  );
}

function ClubsLoading() {
  const { club_categories: allCategories } = useAppConstants();
  const school = useRequestSchool();
  useKeptFilters(useClubFiltersStore, school);
  useKeptFilters(useSearchStore, school);
  const { searchQuery, filters } = useClubFiltersStore(useShallow(({ searchQuery, filters }) => ({ searchQuery, filters })));
  const canReset = useClubFiltersStore(directoryFiltersChanged);
  const nonClubs = useNonClubHosts(school);
  const hostScope = useSearchStore((state) => state.hostScope);
  const state: ClubsHeaderState = {
    ...filters, appliedQueryKey: "", setAddedSince: ignore, clearNew: ignore,
    searchQuery, setSearchQuery: ignore, submitSearch: ignore, clearSearch: ignore,
    setMinEvents: ignore, toggleCategory: ignore, allCategories, setActiveTab: ignore,
    hostScope: nonClubs !== null && filters.activeTab === "all" ? hostScope : null, setHostScope: ignore,
    canReset, resetFilters: ignore,
  };
  return (
    <>
      <ClubsPageHeader state={state} count={null} updatedAtMs={null} placeholder disabled />
      <ClubList clubs={[]} savedClubIds={NO_IDS} isLoading />
    </>
  );
}

function PositionsLoading() {
  useKeptFilters(usePositionFiltersStore, useRequestSchool());
  const { searchQuery, filters } = usePositionFiltersStore(useShallow(({ searchQuery, filters }) => ({ searchQuery, filters })));
  const canReset = usePositionFiltersStore(directoryFiltersChanged);
  const state: PositionsHeaderState = {
    ...filters, appliedQueryKey: "", searchQuery, setSearchQuery: ignore, submitSearch: ignore, clearSearch: ignore,
    setPositionType: ignore, setAddedSince: ignore, clearNew: ignore, setPast: ignore, canReset, resetFilters: ignore,
  };
  return (
    <>
      <PositionsPageHeader state={state} count={null} updatedAtMs={null} placeholder latest={null} disabled />
      <PositionListSkeleton />
    </>
  );
}

/** The events, clubs or positions page before its data arrives. */
export function DiscoveryLoading({ resource }: { resource: "events" | "clubs" | "positions" }) {
  return (
    <Stack gap={2} data-slot="discovery-loading" aria-busy="true">
      {resource === "events" ? <EventsLoading /> : resource === "clubs" ? <ClubsLoading /> : <PositionsLoading />}
    </Stack>
  );
}
