import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { CampusPlaceCard, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { EventViewSkeleton, EventViewSurface } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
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
  const { isDarkMode } = useDarkMode();
  // A theme switch makes the scene again in the new kit, where the last one stood.
  const lastViewRef = useRef<WorldView | undefined>(undefined);
  // And clear of the place card the last one was, so the view does not glide back over to it.
  const insetRef = useRef(NO_COVER);
  const goingIds = useGoingEventIds();
  const { world, places, byPlace, failed } = useCampusWorld(school, events);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  const [cover, setCover] = useState(NO_COVER);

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
  if (!world || !places || !byPlace) return <EventViewSkeleton variant="world" />;

  const selectPlace = (placeId: string) => {
    setSelectedId(placeId);
    sceneRef.current?.select(placeId, true);
  };

  return (
    <EventViewSurface variant="world" aria-label={t("events.views.map")}>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {/* Only buildings holding events are named: "Student Life Centre (4)" up close, "SLC (4)" from afar.
              Pressing a name picks its building at once, so the press never reaches the map to pan it;
              a key press on a focused name clicks it. */}
          {[...(byPlace ?? [])].map(([placeId, placed]) => {
            const place = places.get(placeId);
            if (!place) return null;
            return <Button key={placeId} activation="click" variant="ghost" className="campus-world-pin" data-campus-anchor={placeId} hidden aria-label={t("events.views.clusterAt", { count: placed.length, location: place.name })}
              onPointerDown={event => {
                event.stopPropagation();
                if (event.button === 0) selectPlace(placeId);
              }}
              onClick={event => { if (event.detail === 0) selectPlace(placeId); }}>
              <span data-detail="near">{`${place.title} (${placed.length})`}</span>
              <span data-detail="far">{`${place.short} (${placed.length})`}</span>
            </Button>;
          })}
        </div>
      </div>
      {selectedPlace && selectedEvents.length ? <CampusPlaceCard title={selectedPlace.title} code={selectedPlace.short} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={() => setSelectedId(null)} onEventClick={onEventClick} onCover={setCover} /> : null}
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
    </EventViewSurface>
  );
}
