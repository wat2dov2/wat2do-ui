import { useMemo } from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { useGoingEvents } from "@/features/events/hooks/useGoingEvents";
import { LazyImage } from "@/shared/ui/lazy-image";
import { AvatarStack } from "@/shared/ui/avatar-stack";
import { Stack } from "@/shared/layout/stack";
import { Button } from "@/shared/ui/button";
import { Drawer, DrawerContent, DrawerHeader, DrawerTitle } from "@/shared/ui/drawer";
import { DrawerBody } from "@/shared/layout/drawer-body";
import { formatCardDate, formatCardTime, isEventHappeningNow } from "@/shared/utils/date";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { controlBox } from "@/shared/config/controlBox";
import { getEventImageStatus } from "@/shared/utils/event";
import { logoThumbnailUrl, posterThumbnailUrl } from "@/shared/utils/media";
import type { Event } from "@/shared/types";
import "./events-map.css";

/** The events the reader is going to, for the posters' status rings. */
export function useGoingEventIds(): ReadonlySet<number> {
  const { data: goingSelections = [] } = useGoingEvents();
  return useMemo(() => new Set(goingSelections.map(selection => selection.event_id)), [goingSelections]);
}

function EventMapPoster({ event, isGoing }: { event: Event; isGoing: boolean }) {
  const live = isEventHappeningNow(event);
  const poster = event.source_image_url;
  const logo = event.club_logo_url;
  return <span className={live ? "event-map-poster animate-pulse-live" : "event-map-poster"} data-status={getEventImageStatus(event, isGoing)} data-featured={event.featured || undefined} data-live={live || undefined}>
    {/* Markers are 64 px, so a poster or club logo shows its stored thumbnail. */}
    <LazyImage src={poster ? posterThumbnailUrl(poster) : logo && logoThumbnailUrl(logo)} fallbackSrc={poster ?? logo} alt="" width={64} height={64} loading="eager" />
  </span>;
}

/** A place's pin on a map: its first posters fanned out, and how many events it holds. */
export function EventMapMarker({ events, goingIds, label, onSelect }: { events: Event[]; goingIds: ReadonlySet<number>; label: string; onSelect: () => void }) {
  return <Button activation="click" variant="ghost" size="icon" className="event-map-marker" aria-label={label} onPointerDown={event => event.stopPropagation()} onClick={event => {
    event.stopPropagation();
    onSelect();
  }}>
    <span className="event-map-poster-stack" data-count={Math.min(events.length, controlBox.eventDiscovery.views.map_marker_preview_count)}>
      {events.slice(0, controlBox.eventDiscovery.views.map_marker_preview_count).map(event => <EventMapPoster key={event.id} event={event} isGoing={goingIds.has(event.id)} />)}
    </span>
    {events.length > 1 ? <span className="event-map-marker-count">{events.length}</span> : null}
  </Button>;
}

function EventMapSelectionList({ events, school, goingIds, onEventClick }: { events: Event[]; school: string; goingIds: ReadonlySet<number>; onEventClick: (event: Event) => void }) {
  const { i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timezone = getSchoolTimezone(school);
  return <Stack gap={2}>
    {events.map(event => <Button key={event.id} variant="ghost" className="event-map-row" onClick={() => onEventClick(event)}>
      <EventMapPoster event={event} isGoing={goingIds.has(event.id)} />
      <span className="event-map-row-copy">
        <strong>{event.title}</strong>
        <span>{`${formatCardDate(event, timezone, i18n.language)}, ${formatCardTime(event, timezone, i18n.language)}`}</span>
        <span className="event-map-row-club"><AvatarStack size="sm" avatars={[
          { name: event.club, src: event.club_logo_url ?? "" },
          ...(event.cohosts ?? []).map(club => ({ name: club.club_name, src: club.logo_url ?? "" })),
        ]} /><span>{event.club}</span></span>
      </span>
    </Button>)}
  </Stack>;
}

/**
 * The events of the place picked on a map: a panel over the map's right side,
 * or a bottom sheet on phones. Opening an event closes the sheet first.
 */
export function EventMapSelectionPanel({ heading, events, school, goingIds, mobile, onClose, onEventClick }: {
  heading: string;
  events: Event[];
  school: string;
  goingIds: ReadonlySet<number>;
  mobile: boolean;
  onClose: () => void;
  onEventClick: (event: Event) => void;
}) {
  const { t } = useTranslation();
  const list = events.length ? <EventMapSelectionList events={events} school={school} goingIds={goingIds} onEventClick={event => {
    if (mobile) onClose();
    onEventClick(event);
  }} /> : null;
  const close = <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={onClose}><X /></Button>;
  if (mobile) {
    return <Drawer open={events.length > 0} onOpenChange={open => { if (!open) onClose(); }}>
      <DrawerContent aria-describedby={undefined}>
        <DrawerHeader>
          <Stack direction="horizontal" justify="between" align="center" gap={2}>
            <DrawerTitle>{heading}</DrawerTitle>
            {close}
          </Stack>
        </DrawerHeader>
        <DrawerBody>{list}</DrawerBody>
      </DrawerContent>
    </Drawer>;
  }
  if (!events.length) return null;
  return <aside className="event-map-sheet" aria-label={heading}>
    <Stack direction="horizontal" justify="between" align="center" gap={2}>
      <strong>{heading}</strong>
      {close}
    </Stack>
    {list}
  </aside>;
}
