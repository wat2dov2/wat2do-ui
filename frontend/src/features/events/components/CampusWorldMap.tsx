import { memo, useCallback, useDeferredValue, useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CampusPlaceCard, SeeAllOnMapButton, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { EventMapSurface, EventViewSkeleton } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
import type { CampusPlace } from "@/features/events/lib/campusWorld";
import { CampusWorldScene } from "@/features/events/lib/campusWorldScene";
import type { WorldView } from "@/features/events/lib/campusWorldGeometry";
import { controlBox } from "@/shared/config/controlBox";
import { useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { Button } from "@/shared/ui/button";
import type { Event } from "@/shared/types";
import "./campus-world-map.css";

const NO_EVENTS: Event[] = [];
const NO_COVER = { right: 0, bottom: 0 };
const DEG = Math.PI / 180;

function supportsWebGL2(): boolean {
  try {
    return Boolean(document.createElement("canvas").getContext("webgl2"));
  } catch {
    return false;
  }
}

/**
 * The events map as the school's hand-built 3D campus: the same filtered
 * events, pins and event list as the flat map, with each pin standing on its
 * building. It ends at the campus, so events with a place it does not have get
 * a button to the flat map of all of them (`onSeeAll`). Without WebGL2, or when
 * the world cannot load or draw, it shows `fallback` (the flat map) instead.
 */
export function CampusWorldMap({ fallback, ...props }: {
  events: Event[];
  school: string;
  onEventClick: (event: Event) => void;
  onSeeAll: () => void;
  fallback: ReactNode;
}) {
  const [webgl] = useState(supportsWebGL2);
  return webgl ? <CampusWorld {...props} fallback={fallback} /> : fallback;
}

function CampusWorld({ events, school, onEventClick, onSeeAll, fallback }: Parameters<typeof CampusWorldMap>[0]) {
  const { t } = useTranslation();
  const mobile = useMobileClickActivation();
  const { isDarkMode } = useDarkMode();
  // A theme switch makes the scene again in the new kit, where the last one stood.
  const lastViewRef = useRef<WorldView | undefined>(undefined);
  // And clear of the place card the last one was, so the view does not glide back over to it.
  const insetRef = useRef(NO_COVER);
  const goingIds = useGoingEventIds();
  // A filter shows on its chip at once; the map follows in the background, rendered by React in slices,
  // so changing a filter never holds up a frame.
  const shownEvents = useDeferredValue(events);
  const { world, places, pinned, failed } = useCampusWorld(school, shownEvents);
  const byPlace = pinned?.byPlace;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [cover, setCover] = useState(NO_COVER);
  const selectPlace = useCallback((placeId: string) => {
    setSelectedId(placeId);
    sceneRef.current?.select(placeId, true);
  }, []);
  const closeCard = useCallback(() => setSelectedId(null), []);

  // The scene lives as long as its world; every callback it holds goes through refs or setters.
  useEffect(() => {
    if (!world || !places || !surfaceRef.current || !canvasRef.current || !overlayRef.current) return;
    const settings = controlBox.eventDiscovery.views.campus_world;
    let scene: CampusWorldScene;
    try {
      scene = new CampusWorldScene({
        canvas: canvasRef.current,
        surface: surfaceRef.current,
        overlay: overlayRef.current,
        world,
        places,
        limits: { minDistance: settings.min_distance_metres, maxDistance: settings.max_distance_metres, maxTilt: settings.max_tilt_degrees * DEG },
        slowFrameMs: settings.slow_frame_ms,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        dark: isDarkMode,
        view: lastViewRef.current,
        inset: insetRef.current,
        onSelect: placeId => {
          setSelectedId(placeId);
          if (placeId) sceneRef.current?.select(placeId, true);
        },
        onContextLost: () => setSceneFailed(true),
      });
    } catch {
      // No WebGL context after all (a blocked GPU, too many contexts).
      queueMicrotask(() => setSceneFailed(true));
      return;
    }
    sceneRef.current = scene;
    return () => {
      lastViewRef.current = scene.currentView();
      sceneRef.current = null;
      scene.dispose();
    };
  }, [world, places, isDarkMode]);

  const selectedEvents = (selectedId && byPlace?.get(selectedId)) || NO_EVENTS;
  const selectedPlace = selectedId ? places?.get(selectedId) : undefined;
  const panelOpen = selectedEvents.length > 0;

  // These follow the scene too (isDarkMode makes a new one), after the effect above has made it.
  // Only buildings holding events that pass the filters wear the event colours and are tappable.
  useEffect(() => {
    sceneRef.current?.setActivePlaces(byPlace?.keys() ?? []);
  }, [byPlace, world, isDarkMode]);
  useEffect(() => {
    sceneRef.current?.select(panelOpen ? selectedId : null, false);
  }, [panelOpen, selectedId, isDarkMode]);
  // The place card covers part of the map, so the picked building moves clear of it.
  useEffect(() => {
    insetRef.current = panelOpen ? cover : NO_COVER;
    sceneRef.current?.setInset(insetRef.current);
  }, [panelOpen, cover, isDarkMode]);
  // Pins and labels are this component's elements; the scene moves them every frame.
  useEffect(() => {
    sceneRef.current?.refreshAnchors();
  });

  if (failed || sceneFailed) return fallback;
  if (!world || !places || !pinned) return <EventViewSkeleton variant="world" />;

  return (
    <EventMapSurface variant="world" missing={pinned.missing}>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {/* Only buildings holding events are named: "Student Life Centre (4)" up close, "SLC (4)" from afar. */}
          {[...pinned.byPlace].map(([placeId, placed]) => {
            const place = places.get(placeId);
            return place ? <CampusPin key={placeId} place={place} count={placed.length} onPick={selectPlace} /> : null;
          })}
        </div>
      </div>
      {selectedPlace && selectedEvents.length ? <CampusPlaceCard title={selectedPlace.title} code={selectedPlace.short} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={closeCard} onEventClick={onEventClick} onCover={setCover} /> : null}
      {pinned.elsewhere > 0 ? <div className="event-map-actions">
        <SeeAllOnMapButton count={shownEvents.filter(event => event.map_coordinates).length} onClick={onSeeAll} />
      </div> : null}
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
    </EventMapSurface>
  );
}

/**
 * A building's name over the map. Pressing it picks the building at once, so the press never reaches the
 * map to pan it; a key press on a focused name clicks it. Memoised: a filter change redraws only the
 * names whose count changed.
 */
const CampusPin = memo(function CampusPin({ place, count, onPick }: { place: CampusPlace; count: number; onPick: (placeId: string) => void }) {
  const { t } = useTranslation();
  return <Button activation="click" variant="ghost" className="campus-world-pin" data-campus-anchor={place.id} hidden aria-label={t("events.views.clusterAt", { count, location: place.name })}
    onPointerDown={event => {
      event.stopPropagation();
      if (event.button === 0) onPick(place.id);
    }}
    onClick={event => { if (event.detail === 0) onPick(place.id); }}>
    <span data-detail="near">{`${place.title} (${count})`}</span>
    <span data-detail="far">{`${place.short} (${count})`}</span>
  </Button>;
});
