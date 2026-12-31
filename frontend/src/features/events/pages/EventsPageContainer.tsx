import { useMemo, useCallback, useState } from "react";
import { useTranslation } from "react-i18next";
import { EventsBrowseViews } from "@/features/events/components/EventsBrowseViews";
import { EventsPageHeader } from "@/features/events/components/EventsPageHeader";
import { EventHighlightSections } from "@/features/events/components/EventHighlightSections";
import { Button } from "@/shared/ui/button";
import { useEventsPageData } from "@/features/events/hooks/useEventsPageData";
import { useEmailedEventsLink } from "@/features/events/hooks/useEmailedEventsLink";
import type { Event } from "@/shared/types";
import { CareerPointer } from "@/features/premium/components/CareerPointer";
import { usePosterLandingConfirmation } from "@/features/qrcode/hooks/usePosterLandingConfirmation";
import { EmptyState, LoadFailureNotice } from "@/shared/feedback";
import { Stack } from "@/shared/layout";
import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import type { EventFeedFirstScreen } from "@/features/events/lib/eventFeedFirstScreen";
import { EventDetailsModal } from "@/features/events/components/EventDetailsModal";
import { useRestoreEventFiltersAfterSignIn } from "@/features/search/hooks/useRestoreEventFiltersAfterSignIn";
import { useRestoreDrawerAfterSignIn } from "@/features/auth/hooks/useSignupPrompt";
import { useSearchStore } from "@/features/search";

const NO_EVENTS: Event[] = [];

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
  useEmailedEventsLink();

  const { t } = useTranslation();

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
    latestAddedKnown,
    updatedAtMs,
    currentTimeMs,

    filters,
    allEvents,
    highlights,
  } = useEventsPageData({
    firstScreen,
    initialSchool,
  });
  // Kept with the filters, per school, so a reload or a later visit opens on it.
  const view = useSearchStore((state) => state.view);
  const setView = useSearchStore((state) => state.setView);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);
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
  // No search or filter touches the highlights, the host choice included (Tony, 2026-12-27):
  // they stay above every view, and the filter bar keeps the results in view, so the
  // reader can always scroll back up to them.
  const { nonClubs, hostScope } = filters;
  const institutionalOnly = nonClubs !== null && hostScope === "institutional";
  // Everything waiting for the rest of the feed says so the same way, with a way to try again.
  const loadFailureNotice = restLoadFailed ? (
    <LoadFailureNotice message={t("events.loadFailed")} onRetry={refreshEvents} retrying={isRefreshing} />
  ) : undefined;

  return (
    <>
      <Stack gap={2}>
        {!error ? (
          <EventHighlightSections highlights={highlights} eventStats={eventStats} onEventClick={handleEventClick} />
        ) : null}
        <EventsPageHeader
          filters={filters}
          school={initialSchool}
          view={view}
          onViewChange={setView}
          count={listing?.total ?? null}
          updatedAtMs={updatedAtMs}
          latest={latestAddedEvent ? { item: latestAddedEvent, onSelect: handleLatestAddedEventSearch } : latestAddedKnown ? undefined : null}
          currentTimeMs={currentTimeMs}
          disabled={isLoading || Boolean(error)}
          eventStatsReady={eventStats !== null}
          goingEventsReady={goingEventsReady}
          appliedQueryKey={appliedQueryKey}
          onEventClick={handleEventClick}
        />

        <Stack
          as="main"
          className="relative z-10 w-full"
          role="main"
          aria-label={t("search.ariaLabel")}
        >
          {filters.employersOnCampus ? <CareerPointer /> : null}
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
              // A search, a filter or University only asks for particular events, so its answer folds none.
              foldedNonClubs={hasActiveFilters || hostScope !== "all" ? null : nonClubs}
              institutionalOnly={institutionalOnly}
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
      </Stack>
      {hasOpenedDetails ? (
        <EventDetailsModal
          eventId={selectedEventId}
          event={selectedEvent}
          onClose={handleCloseEventDetails}
          allEvents={listing?.complete ? listing.events : null}
          navigationEvents={openedFromRow}
          />
      ) : null}
    </>
  );
}
