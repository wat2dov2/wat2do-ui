import { useEffect, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { Minus, Navigation2, Plus } from "lucide-react";
import { EventMapSelectionPanel, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { EventViewSkeleton, EventViewSurface } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
import { CampusWorldScene } from "@/features/events/lib/campusWorldScene";
import { controlBox } from "@/shared/config/controlBox";
import { useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import { Button } from "@/shared/ui/button";
import type { Event } from "@/shared/types";
import "./campus-world-map.css";

/** The sun moves; the light follows it this often. */
const SUN_UPDATE_MS = 60_000;
/** How long "use two fingers" and "hold Ctrl" stay up after the gesture that needs them. */
const GESTURE_HINT_MS = 1600;
const ZOOM_STEP = 1.6;
const NO_EVENTS: Event[] = [];
const DEG = Math.PI / 180;
/** The desktop panel's width (`.event-map-sheet`), and how much of the map a phone's sheet covers. */
const PANEL_WIDTH_PX = 320;
const SHEET_COVER = 0.55;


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
  const goingIds = useGoingEventIds();
  const { world, places, byPlace, failed } = useCampusWorld(school, events);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<SVGSVGElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [hint, setHint] = useState<"wheel" | "touch" | null>(null);
  const hintTimer = useRef<number>(0);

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
        onSelect: placeId => {
          setSelectedId(placeId);
          if (placeId) sceneRef.current?.select(placeId, true);
        },
        onHeading: heading => {
          if (compassRef.current) compassRef.current.style.transform = `rotate(${heading}rad)`;
        },
        onGestureHint: gesture => {
          setHint(gesture);
          window.clearTimeout(hintTimer.current);
          hintTimer.current = window.setTimeout(() => setHint(null), GESTURE_HINT_MS);
        },
        onContextLost: () => setSceneFailed(true),
      });
    } catch {
      // No WebGL context after all (a blocked GPU, too many contexts).
      queueMicrotask(() => setSceneFailed(true));
      return;
    }
    sceneRef.current = scene;
    const sun = window.setInterval(() => scene.setTime(Date.now()), SUN_UPDATE_MS);
    return () => {
      window.clearInterval(sun);
      window.clearTimeout(hintTimer.current);
      sceneRef.current = null;
      scene.dispose();
    };
  }, [world, places]);

  const selectedEvents = (selectedId && byPlace?.get(selectedId)) || NO_EVENTS;
  const selectedPlace = selectedId ? places?.get(selectedId) : undefined;
  const panelOpen = selectedEvents.length > 0;

  // Only buildings holding events that pass the filters are tinted and tappable.
  useEffect(() => {
    sceneRef.current?.setActivePlaces(byPlace?.keys() ?? []);
  }, [byPlace, world]);
  useEffect(() => {
    sceneRef.current?.select(panelOpen ? selectedId : null, false);
  }, [panelOpen, selectedId]);
  // The panel covers the map's right side, and the phone's sheet its lower half, so the picked place moves clear of them.
  useEffect(() => {
    const surface = surfaceRef.current;
    if (!surface) return;
    sceneRef.current?.setInset({
      right: panelOpen && !mobile ? Math.min(PANEL_WIDTH_PX, surface.clientWidth * 0.85) : 0,
      bottom: panelOpen && mobile ? surface.clientHeight * SHEET_COVER : 0,
    });
  }, [panelOpen, mobile]);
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
  const heading = t("events.views.clusterAt", { count: selectedEvents.length, location: selectedPlace?.name ?? "" });

  return (
    <EventViewSurface variant="world" aria-label={t("events.views.map")}>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {/* Only buildings holding events are named: "Student Life Centre (4)" up close, "SLC (4)" from afar. */}
          {[...(byPlace ?? [])].map(([placeId, placed]) => {
            const place = places.get(placeId);
            if (!place) return null;
            return <Button key={placeId} activation="click" variant="ghost" className="campus-world-pin" data-campus-anchor={placeId} hidden aria-label={t("events.views.clusterAt", { count: placed.length, location: place.name })} onClick={() => selectPlace(placeId)}>
              <span data-detail="near">{`${place.title} (${placed.length})`}</span>
              <span data-detail="far">{`${place.short} (${placed.length})`}</span>
            </Button>;
          })}
        </div>
      </div>
      <div className="campus-world-controls">
        <Button variant="outline" size="icon" aria-label={t("events.views.zoomIn")} onClick={() => sceneRef.current?.zoom(ZOOM_STEP)}><Plus /></Button>
        <Button variant="outline" size="icon" aria-label={t("events.views.zoomOut")} onClick={() => sceneRef.current?.zoom(1 / ZOOM_STEP)}><Minus /></Button>
        <Button variant="outline" size="icon" aria-label={t("events.views.faceNorth")} onClick={() => sceneRef.current?.faceNorth()}><Navigation2 ref={compassRef} /></Button>
      </div>
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
      {hint ? <p className="campus-world-hint" role="status">{t(hint === "wheel" ? "events.views.scrollZoomHint" : "events.views.twoFingerHint")}</p> : null}
      <EventMapSelectionPanel heading={heading} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={() => setSelectedId(null)} onEventClick={onEventClick} />
    </EventViewSurface>
  );
}
