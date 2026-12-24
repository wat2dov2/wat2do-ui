"use client";

import { useCallback, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { EventList } from "@/features/events/components/EventList";
import { EventDetailsModal } from "@/features/events/components/EventDetailsModal";
import { useRestoreDrawerAfterSignIn } from "@/features/auth/hooks/useSignupPrompt";
import { fetchClubEvents } from "@/features/events/api/events.api";
import { useEventStats } from "@/features/events/hooks/useEventStats";
import { useCurrentTime } from "@/features/events/hooks/useGoingEvents";
import { orderClubEvents } from "@/features/events/lib/clubEventOrder";
import { useIsCampusClub } from "@/features/clubs/hooks/useNonClubHosts";
import { controlBox } from "@/shared/config/controlBox";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { Event } from "@/shared/types";

interface ClubEventsGridProps {
  clubId: number;
  school: string;
  /** Server-rendered events; without them the grid fetches on mount. */
  initialEvents?: Event[];
}

/**
 * Every event one club has run, past included, as a flat grid.
 *
 * The club page is the host's whole record, so there are no filters and
 * no date-section headings. The backend returns one flat date-ascending list,
 * which would open the page on the host's oldest event; ordering here puts what
 * is still to come first (soonest first), then history (most recent first).
 * A campus office's page lists only what is still to come (`useIsCampusClub`).
 */
export function ClubEventsGrid({
  clubId,
  school,
  initialEvents,
}: ClubEventsGridProps) {
  const { data: events, isPending } = useQuery({
    queryKey: queryKeys.events.byClub(clubId, school),
    queryFn: () => fetchClubEvents(clubId, school),
    enabled: clubId > 0 && Boolean(school),
    initialData: initialEvents,
    staleTime: controlBox.clientCache.liveEventDataStaleMs,
  });
  const { data: eventStatsData, isSuccess: eventStatsReady } = useEventStats(school);
  const currentTimeMs = useCurrentTime();
  const upcomingOnly = useIsCampusClub(clubId, school);
  const [selectedEventId, setSelectedEventId] = useState<number | null>(null);

  // `initialEvents` arrives from the server already in this order, so the
  // no-clock case is a pass-through rather than a different order the page
  // would visibly rearrange itself out of once the clock arrived.
  const clubEvents = useMemo(() => {
    const all = events ?? [];
    return currentTimeMs === null
      ? all
      : orderClubEvents(all, currentTimeMs, { upcomingOnly });
  }, [currentTimeMs, events, upcomingOnly]);
  const selectedEvent = useMemo(
    () => clubEvents.find((event) => event.id === selectedEventId) ?? null,
    [clubEvents, selectedEventId],
  );

  const handleEventClick = useCallback((event: Event) => {
    setSelectedEventId(event.id);
  }, []);

  const handleCloseEventDetails = useCallback(() => {
    setSelectedEventId(null);
  }, []);
  useRestoreDrawerAfterSignIn("clubEventsDrawer", selectedEventId, setSelectedEventId);

  return (
    <>
      <EventList
        events={clubEvents}
        onEventClick={handleEventClick}
        eventStats={eventStatsReady ? (eventStatsData ?? {}) : null}
        isLoading={isPending}
        groupByDateSections={false}
      />
      <EventDetailsModal
        eventId={selectedEventId}
        event={selectedEvent}
        onClose={handleCloseEventDetails}
        allEvents={clubEvents}
      />
    </>
  );
}
