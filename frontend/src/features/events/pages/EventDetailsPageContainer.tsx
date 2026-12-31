"use client";

import { useCallback } from "react";
import { useParams, useRouter } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import { EventDetailsBodySkeleton } from "@/features/events/components/EventDetailsDrawerSkeleton";
import {
  EventActions,
  EventActionsPlaceholder,
  EventDetailsBody,
  EventDetailsSimilarEvents,
  EventDetailsSimilarEventsSkeleton,
} from "@/features/events/components/EventDetailsSections";
import {
  cachedEvent,
  fetchEventById,
  eventFeedQueryOptions,
} from "@/features/events/api/events.api";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { controlBox } from "@/shared/config/controlBox";
import { useIntersectionObserver } from "@/shared/hooks/useIntersectionObserver";
import { usePageBack } from "@/shared/hooks/usePageBack";
import { ROUTES } from "@/shared/constants/routes";
import { queryKeys } from "@/shared/lib/queryKeys";
import { Container, PageHeader, Stack } from "@/shared/layout";
import type { Event } from "@/shared/types";

/** How far below the screen "More events" starts loading its feed. */
const MORE_EVENTS_PRELOAD_MARGIN = "600px";

interface EventDetailsPageContainerProps {
  eventId: number;
  initialEvent: Event;
}

/** The page's header, shared by the page and its loading state. */
function EventDetailsPageHeader({ event, clubId }: { event: Event | undefined; clubId?: number | null }) {
  const { t } = useTranslation();
  const back = usePageBack({ href: ROUTES.EVENTS, label: t("events.allEvents") });
  return (
    <PageHeader
      back={back}
      actions={event ? <EventActions event={event} /> : <EventActionsPlaceholder clubId={clubId} />}
    />
  );
}

/** The event page before its event loads, laid out like the page itself. */
export function EventDetailsPageSkeleton() {
  const params = useParams<{ id?: string }>();
  // Opened from a list, the event's club is known, so its team's controls hold their places.
  const clubId = cachedEvent(Number(params.id))?.club_id;
  return (
    <Container size="lg">
      <Stack gap={6}>
        <EventDetailsPageHeader event={undefined} clubId={clubId} />
        <EventDetailsBodySkeleton />
        <EventDetailsSimilarEventsSkeleton />
      </Stack>
    </Container>
  );
}

/** Dedicated /events/[id] page: poster + hosts on the left, details on the right. */
export function EventDetailsPageContainer({
  eventId,
  initialEvent,
}: EventDetailsPageContainerProps) {
  const { t } = useTranslation();
  const router = useRouter();
  const { data: event, isPending } = useQuery({
    queryKey: queryKeys.events.detail(eventId),
    queryFn: () => fetchEventById(eventId),
    enabled: Number.isFinite(eventId),
    initialData: initialEvent,
    staleTime: controlBox.clientCache.liveEventDataStaleMs,
  });
  const { ref: moreEventsRef, hasIntersected: moreEventsNear } =
    useIntersectionObserver<HTMLElement>({ rootMargin: MORE_EVENTS_PRELOAD_MARGIN });
  // The school's whole feed only fills "More events" at the bottom, so it loads
  // as that comes near, unless an earlier page already has it.
  const { data: schoolFeed, isFetching: feedLoading, isError: feedFailed } = useQuery({
    ...eventFeedQueryOptions(event?.school ?? ""),
    enabled: Boolean(event?.school) && moreEventsNear,
  });
  const handleSimilarEventClick = useCallback(
    (similarEvent: Event) => {
      router.push(eventPagePath(similarEvent.id));
    },
    [router],
  );

  return (
    <Container size="lg">
      <Stack gap={6}>
        <EventDetailsPageHeader event={event} />
        {event ? (
          <>
            <EventDetailsBody event={event} school={event.school} />
            {schoolFeed ? (
              <EventDetailsSimilarEvents
                event={event}
                events={schoolFeed.items}
                onEventClick={handleSimilarEventClick}
              />
            ) : feedFailed ? null : (
              <EventDetailsSimilarEventsSkeleton ref={moreEventsRef} busy={feedLoading} />
            )}
          </>
        ) : isPending ? (
          <EventDetailsBodySkeleton />
        ) : (
          <p role="alert">{t("common.error")}</p>
        )}
      </Stack>
    </Container>
  );
}
