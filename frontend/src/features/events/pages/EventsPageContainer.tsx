import dynamic from "next/dynamic";
import { useMemo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { EVENT_MAP_VIEW_CLASS, EventsBrowseViews } from "@/features/events/components/EventsBrowseViews";
import { EventsPageHeader } from "@/features/events/components/EventsPageHeader";
import { EventHighlightSections } from "@/features/events/components/EventHighlightSections";
import { EventViewSkeleton } from "@/features/events/components/EventViewSurface";
import { Button } from "@/shared/ui/button";
import { useEventsPageData } from "@/features/events/hooks/useEventsPageData";
import { useNewEventsLink } from "@/features/events/hooks/useNewEventsLink";
import { useSideBySideMap } from "@/features/events/hooks/useSideBySideMap";
import type { Event } from "@/shared/types";
import { usePosterLandingConfirmation } from "@/features/qrcode/hooks/usePosterLandingConfirmation";
import { EmptyState, LoadFailureNotice } from "@/shared/feedback";
import { PageSplit, Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import type { EventFeedFirstScreen } from "@/features/events/lib/eventFeedFirstScreen";
import { EventDetailsModal } from "@/features/events/components/EventDetailsModal";
import { useRestoreEventFiltersAfterSignIn } from "@/features/search/hooks/useRestoreEventFiltersAfterSignIn";
import { useRestoreDrawerAfterSignIn } from "@/features/auth/hooks/useSignupPrompt";
import { useSearchStore } from "@/features/search";

const NO_EVENTS: Event[] = [];

// Loaded (three.js and the campus world) only for a reader who gets the map beside the list.
const SideBySideMap = dynamic(() => import("@/features/events/components/SideBySideMap").then(module => module.SideBySideMap), { ssr: false, loading: () => <EventViewSkeleton variant="beside" /> });

interface EventsPageContainerProps {
  /** The server's first screen of the feed, or null when it could not read the feed. */
  firstScreen: EventFeedFirstScreen | null;
  initialSchool: string;
}

export function EventsPageContainer({
  firstScreen,
  initialSchool,
}: EventsPageContainerProps) {
  usePosterLandingConfirmation();
  useNewEventsLink();

  const { t } = useTranslation();
  // On a wide window, for the readers trying it, the grid shows beside the school's 3D campus map.
  const sideBySide = useSideBySideMap(initialSchool);

  const {
    appliedQueryKey,
    isLoading,
    error,
    restLoadFailed,
    isRefreshing,
    refreshEvents,
    listing,
    eventStats,
    goingEventsReady,
    latestAddedEvent,
    updatedAtMs,
    currentTimeMs,

    filters,
    allEvents,
    highlights,
    mapEvents,
  } = useEventsPageData({
    firstScreen,
    initialSchool,
    withMap: sideBySide,
  });
  // Kept with the filters, per school, so a reload or a later visit opens on it. Beside the map the list is
  // the grid whatever view is kept: the view never decides who gets the map beside the list, and stays kept.
  const storedView = useSearchStore((state) => state.view);
  const setView = useSearchStore((state) => state.setView);
  const view = sideBySide ? "grid" : storedView;
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
  // The event the drawer shows, which the map beside the list flies to.
  const [shownEvent, setShownEvent] = useState<Event | null>(null);
  const [hasOpenedDetails, setHasOpenedDetails] = useState(false);
  // The row an event was opened from (the featured cards), which the drawer's arrows step through.
  const [openedFromRow, setOpenedFromRow] = useState<readonly Event[] | null>(null);

  const selectedEvent = useMemo(() => {
    if (selectedEventId == null) return null;
    return allEvents.find((e) => e.id === selectedEventId) ?? null;
  }, [selectedEventId, allEvents]);

  const handleEventClick = useCallback((event: Event, row?: readonly Event[]) => {
    setHasOpenedDetails(true);
    setOpenedFromRow(row ?? null);
    setSelectedEventId(event.id);
  }, []);

  const handleCloseEventDetails = useCallback(() => {
    setSelectedEventId(null);
  }, []);

  // Back from signing in to finish something asked here, the page shows what it showed.
  useRestoreEventFiltersAfterSignIn();
  useRestoreDrawerAfterSignIn("eventsPageDrawer", selectedEventId, (eventId) => {
    setHasOpenedDetails(true);
    setOpenedFromRow(null);
    setSelectedEventId(eventId);
  });

  const handleLatestAddedEventSearch = useCallback(() => {
    if (!latestAddedEvent) {
      return;
    }

    filters.setSearchQuery(latestAddedEvent.title);
  }, [filters, latestAddedEvent]);

  const { setStartFrom } = filters;
  // Lifts the start filter alone; the search and every other filter stay.
  const showPastEvents = useCallback(() => setStartFrom(""), [setStartFrom]);

  const hasActiveFilters = filters.filterCount > 0 || filters.searchQuery.trim().length > 0;
  // The highlights stay above every view through any search or filter (the filter
  // bar keeps the results in view), so the reader can always scroll back up to
  // them.
  const showHighlights = !error;
  // Everything waiting for the rest of the feed says so the same way, with a way to try again.
  const loadFailureNotice = restLoadFailed ? (
    <LoadFailureNotice message={t("events.loadFailed")} onRetry={refreshEvents} retrying={isRefreshing} />
  ) : undefined;

  // The list: its header (count, search and filters) and the events it finds.
  const list = (
    <>
      <EventsPageHeader
        filters={filters}
        school={initialSchool}
        view={view}
        onViewChange={sideBySide ? undefined : setView}
        count={listing?.total ?? null}
        updatedAtMs={updatedAtMs}
        latest={latestAddedEvent ? { item: latestAddedEvent, onSelect: handleLatestAddedEventSearch } : null}
        currentTimeMs={currentTimeMs}
        disabled={isLoading || Boolean(error)}
        eventStatsReady={eventStats !== null}
        goingEventsReady={goingEventsReady}
        appliedQueryKey={appliedQueryKey}
      />

      <Stack
        as="main"
        className={cn("relative z-10 w-full", view === "map" && EVENT_MAP_VIEW_CLASS)}
        role="main"
        aria-label={t("search.ariaLabel")}
      >
        {error ? (
          <EmptyState title={error} action={
            <Button variant="primary" onClick={refreshEvents}>{t("common.tryAgain")}</Button>
          } />
        ) : (
          <EventsBrowseViews
            view={view}
            school={initialSchool}
            events={listing?.events ?? NO_EVENTS}
            totalCount={listing?.complete === false ? listing.total : undefined}
            onEventClick={handleEventClick}
            onClearFilters={filters.clearAllFilters}
            hasActiveFilters={hasActiveFilters}
            // A search or a filter asks for particular events, so its answer folds none.
            foldedCampusClubIds={hasActiveFilters ? null : filters.campusClubIds}
            includePast={filters.startFrom !== START_FROM_NOW}
            onShowPastEvents={filters.startFrom ? showPastEvents : undefined}
            eventStats={eventStats}
            isLoading={listing === null}
            loadFailureNotice={loadFailureNotice}
            resetKey={appliedQueryKey}
            groupByDateSections={
              filters.sortBy === "date" && filters.sortOrder === "asc"
            }
          />
        )}
      </Stack>
    </>
  );

  return (
    <>
      <Stack gap={2}>
        {showHighlights ? (
          <EventHighlightSections highlights={highlights} eventStats={eventStats} onEventClick={handleEventClick} />
        ) : null}
        {/* The highlights keep the page's width; the map stands beside the list alone, in view while it scrolls. */}
        {sideBySide ? (
          <PageSplit aside={mapEvents ? (
            <SideBySideMap
              school={initialSchool}
              events={mapEvents}
              selectedLocations={filters.selectedLocations}
              locationOptions={filters.locationOptions}
              onLocationsChange={filters.setSelectedLocations}
              shownEvent={shownEvent}
            />
          ) : <EventViewSkeleton variant="beside" />}>
            <Stack gap={2}>{list}</Stack>
          </PageSplit>
        ) : list}
      </Stack>
      {hasOpenedDetails ? (
        <EventDetailsModal
          eventId={selectedEventId}
          event={selectedEvent}
          onClose={handleCloseEventDetails}
          allEvents={listing?.complete ? listing.events : null}
          navigationEvents={openedFromRow}
          beside={sideBySide}
          onShownEventChange={setShownEvent}
          />
      ) : null}
    </>
  );
}
