import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { GraduationCap, MapPinOff, Minus, Navigation2, Plus } from "lucide-react";
import { EventMapMarker, EventMapSelectionPanel, useGoingEventIds } from "@/features/events/components/EventMapSelection";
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
const DEG = Math.PI / 180;
/** The desktop panel's width (`.event-map-sheet`), and how much of the map a phone's sheet covers. */
const PANEL_WIDTH_PX = 320;
const SHEET_COVER = 0.55;

type Selection = { kind: "place"; id: string } | { kind: "offMap" } | null;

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
  const { world, places, placement, failed } = useCampusWorld(school, events);
  const surfaceRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const compassRef = useRef<SVGSVGElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [selection, setSelection] = useState<Selection>(null);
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
          setSelection(placeId ? { kind: "place", id: placeId } : null);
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

  const byPlace = placement?.byPlace;
  const selectedEvents = useMemo(() => {
    if (!placement || !selection) return [];
    return selection.kind === "offMap" ? placement.offMap : placement.byPlace.get(selection.id) ?? [];
  }, [placement, selection]);
  const selectedPlace = selection?.kind === "place" ? places?.get(selection.id) : undefined;
  const panelOpen = selectedEvents.length > 0;

  // Only buildings holding events that pass the filters are tinted and tappable.
  useEffect(() => {
    sceneRef.current?.setActivePlaces(byPlace?.keys() ?? []);
  }, [byPlace, world]);
  useEffect(() => {
    sceneRef.current?.select(panelOpen && selection?.kind === "place" ? selection.id : null, false);
  }, [panelOpen, selection]);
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
  if (!world || !places || !placement) return <EventViewSkeleton variant="map" />;

  const selectPlace = (placeId: string) => {
    setSelection({ kind: "place", id: placeId });
    sceneRef.current?.select(placeId, true);
  };
  const heading = selection?.kind === "offMap"
    ? t("events.views.offMap", { count: selectedEvents.length })
    : t("events.views.clusterAt", { count: selectedEvents.length, location: selectedPlace?.name ?? "" });

  return (
    <EventViewSurface variant="map" aria-label={t("events.views.map")}>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {[...places.values()].map(place => {
            const placed = byPlace?.get(place.id);
            if (placed) {
              return <div key={place.id} className="campus-world-anchor" data-campus-anchor={place.id} data-anchor-kind="marker" hidden>
                <EventMapMarker events={placed} goingIds={goingIds} label={t("events.views.clusterAt", { count: placed.length, location: place.name })} onSelect={() => selectPlace(place.id)} />
              </div>;
            }
            return place.label ? <div key={place.id} className="campus-world-label" data-campus-anchor={place.id} data-anchor-kind="label" aria-hidden hidden>{place.label}</div> : null;
          })}
        </div>
      </div>
      <div className="campus-world-controls">
        <Button variant="outline" size="icon" aria-label={t("events.views.zoomIn")} onClick={() => sceneRef.current?.zoom(ZOOM_STEP)}><Plus /></Button>
        <Button variant="outline" size="icon" aria-label={t("events.views.zoomOut")} onClick={() => sceneRef.current?.zoom(1 / ZOOM_STEP)}><Minus /></Button>
        <Button variant="outline" size="icon" aria-label={t("events.views.faceNorth")} onClick={() => sceneRef.current?.faceNorth()}><Navigation2 ref={compassRef} /></Button>
      </div>
      <div className="event-map-actions">
        <Button variant="outline" className="event-map-action" onClick={() => {
          setSelection(null);
          sceneRef.current?.goHome();
        }}>
          <GraduationCap />{t("events.views.backToCampus")}
        </Button>
        {placement.offMap.length ? <Button variant="outline" className="event-map-action" onClick={() => setSelection({ kind: "offMap" })}>
          <MapPinOff />{t("events.views.offMap", { count: placement.offMap.length })}
        </Button> : null}
      </div>
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
      {hint ? <p className="campus-world-hint" role="status">{t(hint === "wheel" ? "events.views.scrollZoomHint" : "events.views.twoFingerHint")}</p> : null}
      <EventMapSelectionPanel heading={heading} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={() => setSelection(null)} onEventClick={onEventClick} />
    </EventViewSurface>
  );
}
