import { memo, useEffect, useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useTranslation } from "react-i18next";
import { BadgeCheck, Expand, X } from "lucide-react";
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

/**
 * An event's poster on a map: on a marker it loads at once; in a place's list (`loading` "lazy") it loads and
 * decodes in the background, so a card opening mid-flight never stalls the map while its posters decode.
 */
function EventMapPoster({ event, isGoing, loading = "eager" }: { event: Event; isGoing: boolean; loading?: "eager" | "lazy" }) {
  const live = isEventHappeningNow(event);
  const poster = event.source_image_url;
  const logo = event.club_logo_url;
  return <span className={live ? "event-map-poster animate-pulse-live" : "event-map-poster"} data-status={getEventImageStatus(event, isGoing)} data-featured={event.featured || undefined} data-live={live || undefined}>
    {/* Markers are 64 px, so a poster or club logo shows its stored thumbnail. */}
    <LazyImage src={poster ? posterThumbnailUrl(poster) : logo && logoThumbnailUrl(logo)} fallbackSrc={poster ?? logo} alt="" width={64} height={64} loading={loading} />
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

/** Shows every event that has a place, `count` of them, however far from the campus. */
export function SeeAllOnMapButton({ count, onClick }: { count: number; onClick: () => void }) {
  const { t } = useTranslation();
  return <Button variant="outline" onClick={onClick}><Expand />{t("events.views.seeAllOnMap", { count })}</Button>;
}

function EventMapSelectionList({ events, school, goingIds, onEventClick }: { events: Event[]; school: string; goingIds: ReadonlySet<number>; onEventClick: (event: Event) => void }) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timezone = getSchoolTimezone(school);
  return <Stack gap={2}>
    {events.map(event => <Button key={event.id} variant="ghost" className="event-map-row" onClick={() => onEventClick(event)}>
      <EventMapPoster event={event} isGoing={goingIds.has(event.id)} loading="lazy" />
      <span className="event-map-row-copy">
        <strong>{event.title}</strong>
        <span>{`${formatCardDate(event, timezone, i18n.language)}, ${formatCardTime(event, timezone, i18n.language)}`}</span>
        <span className="event-map-row-club"><AvatarStack size="sm" avatars={[
          { name: event.club, src: event.club_logo_url ?? "" },
          ...(event.cohosts ?? []).map(club => ({ name: club.club_name, src: club.logo_url ?? "" })),
        ]} /><span>{event.club}</span>{event.verified && event.club ? (
          // The whole row is one button, so the check is a plain icon here (no tooltip button inside it).
          <span className="event-map-row-check"><BadgeCheck role="img" aria-label={t("events.verified")} className="size-3.5 fill-badge-verified text-badge-verified-foreground [&>path:first-child]:stroke-badge-verified" /></span>
        ) : null}</span>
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

/** How far a drag must travel (px) to open or close the phone sheet instead of counting as a tap. */
const SHEET_DRAG_PX = 24;

/**
 * The picked building's events on the 3D map: a card floating inside the map
 * (its name, code and how many events, then the event list), or on phones a
 * sheet inside the map that peeks with its header and first event and opens
 * by tap or drag. It reports the space it covers so the map keeps the building clear of it,
 * and the page's back-to-top button, which floats over the same corner, steps aside while it shows.
 * Memoised, so a filter change that leaves its events as they are does not redraw it.
 */
export const CampusPlaceCard = memo(function CampusPlaceCard({ title, code, events, school, goingIds, mobile, onClose, onEventClick, onCover }: {
  title: string;
  code: string;
  events: Event[];
  school: string;
  goingIds: ReadonlySet<number>;
  mobile: boolean;
  onClose: () => void;
  onEventClick: (event: Event) => void;
  /** The pixels it covers: its width plus inset on the right (desktop), or its height plus inset at the bottom (phones). */
  onCover: (cover: { right: number; bottom: number }) => void;
}) {
  const { t } = useTranslation();
  const cardRef = useRef<HTMLElement>(null);
  const [expanded, setExpanded] = useState(false);
  const drag = useRef<{ y: number; moved: number } | null>(null);
  const coverRef = useRef(onCover);
  useEffect(() => { coverRef.current = onCover; });

  useEffect(() => {
    const card = cardRef.current;
    if (!card) return;
    const report = () => {
      const box = card.getBoundingClientRect(), parent = card.offsetParent?.getBoundingClientRect();
      if (!parent) return;
      coverRef.current(mobile ? { right: 0, bottom: parent.bottom - box.top } : { right: parent.right - box.left, bottom: 0 });
    };
    report();
    const observer = new ResizeObserver(report);
    observer.observe(card);
    return () => {
      observer.disconnect();
      coverRef.current({ right: 0, bottom: 0 });
    };
  }, [mobile, events.length]);

  const startDrag = (event: ReactPointerEvent) => {
    drag.current = { y: event.clientY, moved: 0 };
    event.currentTarget.setPointerCapture(event.pointerId);
  };
  const moveDrag = (event: ReactPointerEvent) => {
    if (drag.current) drag.current.moved = event.clientY - drag.current.y;
  };
  const endDrag = () => {
    const moved = drag.current?.moved ?? 0;
    drag.current = null;
    if (Math.abs(moved) < SHEET_DRAG_PX) setExpanded(open => !open);
    else setExpanded(moved < 0);
  };

  return <aside ref={cardRef} className="campus-place-card" data-mobile={mobile || undefined} data-expanded={expanded || undefined} data-hides-back-to-top aria-label={title}>
    {mobile ? <button type="button" className="campus-place-card-handle" aria-label={t("events.views.sheetHandle")} aria-expanded={expanded}
      onPointerDown={startDrag} onPointerMove={moveDrag} onPointerUp={endDrag} onPointerCancel={() => { drag.current = null; }} /> : null}
    <header className="campus-place-card-header">
      <div>
        <strong>{title}</strong>
        <span>{`${code} · ${t("events.views.placeEvents", { count: events.length })}`}</span>
      </div>
      <Button variant="ghost" size="icon-sm" aria-label={t("common.close")} onClick={onClose}><X /></Button>
    </header>
    <div className="campus-place-card-list">
      <EventMapSelectionList events={events} school={school} goingIds={goingIds} onEventClick={onEventClick} />
    </div>
  </aside>;
});
