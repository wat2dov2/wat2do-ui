import { useState, useMemo, useCallback, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import { useQuery } from "@tanstack/react-query";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";
import { Separator } from "@/shared/ui/separator";
import { EventDetailsDrawerSkeleton } from "@/features/events/components/EventDetailsDrawerSkeleton";
import {
  EventActions,
  EventDetailsBody,
  EventDetailsSimilarEvents,
  EventDetailsSimilarEventsSkeleton,
} from "@/features/events/components/EventDetailsSections";
import { DrawerBody, Stack } from "@/shared/layout";
import { fetchEventById } from "@/features/events/api/events.api";
import { controlBox } from "@/shared/config/controlBox";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { Event } from "@/shared/types";

interface EventDetailsModalProps {
  eventId?: number | null;
  event: Event | null;
  onClose: () => void;
  /** The list the drawer steps through and draws More events from; null while that list is still loading. */
  allEvents: Event[] | null;
  /** The row the event was opened from, such as the featured cards, which the arrows step through instead. */
  navigationEvents?: readonly Event[] | null;
  /** When true, the More events section is hidden (e.g. in admin panel). */
  hideSimilarEvents?: boolean;
  /**
   * The drawer leaves the window's end half clear on wide screens, for what stands beside the page (its campus map),
   * dims nothing, and stacks the poster above the details in the half it keeps.
   */
  beside?: boolean;
  /** Told the event the drawer shows (its arrows and More events change it), and null once it closes. */
  onShownEventChange?: (event: Event | null) => void;
}

export function EventDetailsModal({
  eventId = null,
  event,
  onClose,
  allEvents,
  navigationEvents: row = null,
  hideSimilarEvents = false,
  beside = false,
  onShownEventChange,
}: EventDetailsModalProps) {
  const { t } = useTranslation();
  const [overrideEvent, setOverrideEvent] = useState<Event | null>(null);
  const [overrideForEventId, setOverrideForEventId] = useState<number | null>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const resolvedEventId = eventId ?? event?.id ?? null;
  const listEvent = event;
  const activeOverride =
    overrideEvent && overrideForEventId === resolvedEventId ? overrideEvent : null;

  // The summary (list/card) payload omits large text like description; only the
  // detail endpoint carries it. `baseEvent` renders instantly for a snappy open;
  // the detail fetch below fills in the missing fields once it resolves.
  const baseEvent = activeOverride ?? listEvent ?? null;
  const detailEventId = baseEvent?.id ?? resolvedEventId;
  // A department calendar's event came whole with the list.
  const hasDetail = !baseEvent?.campus_calendar;

  const { data: fetchedEvent, isPending: isFetchingEvent, isError: isFetchError } = useQuery({
    queryKey: queryKeys.events.detail(detailEventId ?? 0),
    queryFn: () => fetchEventById(detailEventId!),
    enabled: detailEventId != null && hasDetail,
    staleTime: controlBox.clientCache.liveEventDataStaleMs,
  });

  // Detail is authoritative and complete; org link fields it omits survive the
  // spread because they are absent keys on the detail payload.
  const displayedEvent = useMemo(() => {
    const detailForBase =
      fetchedEvent && fetchedEvent.id === baseEvent?.id ? fetchedEvent : null;
    return baseEvent ? { ...baseEvent, ...detailForBase } : fetchedEvent ?? null;
  }, [baseEvent, fetchedEvent]);
  const drawerOpen = resolvedEventId !== null;
  if (!drawerOpen && (overrideEvent !== null || overrideForEventId !== null)) {
    setOverrideEvent(null);
    setOverrideForEventId(null);
  }
  const showSkeleton =
    drawerOpen && displayedEvent == null && !isFetchError && isFetchingEvent;
  const shownEvent = drawerOpen ? displayedEvent : null;
  useEffect(() => {
    onShownEventChange?.(shownEvent);
  }, [onShownEventChange, shownEvent]);

  const handleSimilarEventClick = useCallback((clickedEvent: Event) => {
    setOverrideEvent(clickedEvent);
    setOverrideForEventId(resolvedEventId);
    contentRef.current
      ?.querySelector<HTMLElement>("[data-slot='drawer-body']")
      ?.scrollTo({ top: 0, behavior: "smooth" });
  }, [resolvedEventId]);

  const handleDrawerOpenChange = useCallback(
    (nextOpen: boolean) => {
      if (!nextOpen) {
        onClose();
      }
    },
    [onClose],
  );
  const navigationEvents = row ?? allEvents ?? [];
  const navigationIndex = navigationEvents.findIndex((item) => item.id === displayedEvent?.id);
  const previousEvent = navigationIndex > 0 ? navigationEvents[navigationIndex - 1] : undefined;
  const nextEvent = navigationIndex >= 0 ? navigationEvents[navigationIndex + 1] : undefined;
  const layout = beside ? "stacked" : "columns";

  return (
    <Drawer open={drawerOpen} onOpenChange={handleDrawerOpenChange}>
      <DrawerContent size="detail" beside={beside}>
        <div
          ref={contentRef}
          className="flex min-h-0 flex-1 flex-col"
        >
          {showSkeleton ? (
            <>
              <DrawerTitle className="sr-only">{t("common.loading")}</DrawerTitle>
              <EventDetailsDrawerSkeleton layout={layout} />
            </>
          ) : displayedEvent ? (
            <>
              <DrawerHeader className="text-left" navigation={{ previous: previousEvent ? () => handleSimilarEventClick(previousEvent) : undefined, next: nextEvent ? () => handleSimilarEventClick(nextEvent) : undefined }}>
                <Stack
                  direction="horizontal"
                  justify="end"
                  align="center"
                  gap={3}
                  wrap
                >
                  <EventActions
                    event={displayedEvent}
                    onBeforeEdit={onClose}
                    onDeleted={onClose}
                  />
                </Stack>
              </DrawerHeader>

              <Separator />

              <DrawerBody>
                <DrawerDescription className="sr-only">
                  {t("events.hostedBy")} {displayedEvent.club}
                </DrawerDescription>

                <EventDetailsBody
                  event={displayedEvent}
                  school={displayedEvent.school}
                  isFetchingDetails={hasDetail && isFetchingEvent}
                  onClubNavigate={onClose}
                  layout={layout}
                  renderTitle={(title) => (
                    <DrawerTitle className="text-left text-2xl font-bold leading-tight sm:text-3xl">
                      {title}
                    </DrawerTitle>
                  )}
                />

                {hideSimilarEvents ? null : allEvents ? (
                  <EventDetailsSimilarEvents
                    event={displayedEvent}
                    events={allEvents}
                    onEventClick={handleSimilarEventClick}
                  />
                ) : (
                  <EventDetailsSimilarEventsSkeleton />
                )}
              </DrawerBody>
            </>
          ) : isFetchError ? (
            <DrawerBody className="text-center text-sm text-muted-foreground">
              <DrawerTitle className="sr-only">{t("common.error")}</DrawerTitle>
              <p>{t("common.error")}</p>
            </DrawerBody>
          ) : null}
        </div>
      </DrawerContent>
    </Drawer>
  );
}
