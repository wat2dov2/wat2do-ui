import { memo, useCallback, useDeferredValue, useEffect, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CampusPlaceCard, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { EventViewSkeleton, EventViewSurface } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
import { useCampusWorldScene } from "@/features/events/hooks/useCampusWorldScene";
import type { CampusPlace } from "@/features/events/lib/campusWorld";
import { useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import { Button } from "@/shared/ui/button";
import type { Event } from "@/shared/types";
import "./campus-world-map.css";

const NO_EVENTS: Event[] = [];
const NO_COVER = { right: 0, bottom: 0 };

/** Whether the browser can draw a campus world; without it a map shows its fallback. */
export function supportsWebGL2(): boolean {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

/**
 * The events map as the school's hand-built 3D campus: the same filtered
 * events, pins and event list as the flat map, with each pin standing on its
 * building. Without WebGL2, or when the world cannot load or draw, it shows
 * `fallback` (the flat map) instead.
 */
export function CampusWorldMap({ events, school, onEventClick, fallback }: {
  events: Event[];
  school: string;
  onEventClick: (event: Event) => void;
  fallback: ReactNode;
}) {
  const [webgl] = useState(supportsWebGL2);
  return webgl ? <CampusWorld events={events} school={school} onEventClick={onEventClick} fallback={fallback} /> : fallback;
}

function CampusWorld({ events, school, onEventClick, fallback }: Parameters<typeof CampusWorldMap>[0]) {
  const { t } = useTranslation();
  const mobile = useMobileClickActivation();
  const goingIds = useGoingEventIds();
  // A filter shows on its chip at once; the map follows in the background, rendered by React in slices,
  // so changing a filter never holds up a frame.
  const shownEvents = useDeferredValue(events);
  const { world, places, byPlace, failed } = useCampusWorld(school, shownEvents);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [cover, setCover] = useState(NO_COVER);
  const selectedEvents = (selectedId && byPlace?.get(selectedId)) || NO_EVENTS;
  const selectedPlace = selectedId ? places?.get(selectedId) : undefined;
  const panelOpen = selectedEvents.length > 0;
  const { surfaceRef, canvasRef, overlayRef, currentScene, dark, failed: sceneFailed } = useCampusWorldScene({
    world,
    places,
    // The place card covers part of the map, so the picked building moves clear of it.
    cover: panelOpen ? cover : NO_COVER,
    onSelect: placeId => {
      setSelectedId(placeId);
      if (placeId) currentScene()?.select([placeId], true);
    },
  });

  const selectPlace = useCallback((placeId: string) => {
    setSelectedId(placeId);
    currentScene()?.select([placeId], true);
  }, [currentScene]);
  const closeCard = useCallback(() => setSelectedId(null), []);

  // These follow the scene too (a theme switch makes a new one), after the hook has made it.
  // Only buildings holding events that pass the filters wear the event colours and are tappable.
  useEffect(() => {
    currentScene()?.setActivePlaces(byPlace?.keys() ?? []);
  }, [currentScene, byPlace, world, dark]);
  useEffect(() => {
    currentScene()?.select(panelOpen && selectedId ? [selectedId] : [], false);
  }, [currentScene, panelOpen, selectedId, dark]);
  // Pins and labels are this component's elements; the scene moves them every frame.
  useEffect(() => {
    currentScene()?.refreshAnchors();
  });

  if (failed || sceneFailed) return fallback;
  if (!world || !places || !byPlace) return <EventViewSkeleton variant="world" />;

  return (
    <EventViewSurface variant="world" aria-label={t("events.views.map")}>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {/* Only buildings holding events are named: "Student Life Centre (4)" up close, "SLC (4)" from afar. */}
          {[...byPlace].map(([placeId, placed]) => {
            const place = places.get(placeId);
            return place ? <CampusPin key={placeId} place={place} count={placed.length} onPick={selectPlace} /> : null;
          })}
        </div>
      </div>
      {selectedPlace && selectedEvents.length ? <CampusPlaceCard title={selectedPlace.title} code={selectedPlace.short} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={closeCard} onEventClick={onEventClick} onCover={setCover} /> : null}
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
    </EventViewSurface>
  );
}

/**
 * A building's name over the map. Pressing it picks the building at once, so the press never reaches the
 * map to pan it; a key press on a focused name clicks it. Memoised: a filter change redraws only the
 * names whose count changed. A `callout` stands over the name (the open event, on the map beside the list).
 */
export const CampusPin = memo(function CampusPin({ place, count, onPick, callout }: { place: CampusPlace; count: number; onPick: (placeId: string) => void; callout?: ReactNode }) {
  const { t } = useTranslation();
  return <Button activation="click" variant="ghost" className="campus-world-pin" data-campus-anchor={place.id} hidden aria-label={t("events.views.clusterAt", { count, location: place.name })}
    onPointerDown={event => {
      event.stopPropagation();
      if (event.button === 0) onPick(place.id);
    }}
    onClick={event => { if (event.detail === 0) onPick(place.id); }}>
    {callout}
    <span data-detail="near">{`${place.title} (${count})`}</span>
    <span data-detail="far">{`${place.short} (${count})`}</span>
  </Button>;
});
