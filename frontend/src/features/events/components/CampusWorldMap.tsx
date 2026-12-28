import { memo, useCallback, useDeferredValue, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { GraduationCap } from "lucide-react";
import { CampusPlaceCard, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { EventMapSurface, EventViewSkeleton } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
import { CAMPUS_PIN, joinPlaces, type MapPin } from "@/features/events/lib/campusWorld";
import { CampusWorldScene } from "@/features/events/lib/campusWorldScene";
import type { WorldView } from "@/features/events/lib/campusWorldGeometry";
import { controlBox } from "@/shared/config/controlBox";
import { useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Button } from "@/shared/ui/button";
import type { Event } from "@/shared/types";
import "./campus-world-map.css";

const NO_EVENTS: Event[] = [];
/** Who the streets beyond the campus come from, as the flat map credits them. */
const TILE_CREDITS = [
  { name: "OpenFreeMap", href: "https://openfreemap.org" },
  { name: "© OpenMapTiles", href: "https://www.openmaptiles.org/" },
];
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
 * The events map as the school's hand-built 3D campus with the rest of the
 * world around it: every filtered event that has a place, on campus or off,
 * is on this one map, and the reader goes anywhere on it. Without WebGL2, or
 * when the campus cannot load or draw, it shows `fallback` (the flat map) instead.
 */
export function CampusWorldMap({ fallback, ...props }: {
  events: Event[];
  school: string;
  onEventClick: (event: Event) => void;
  fallback: ReactNode;
}) {
  const [webgl] = useState(supportsWebGL2);
  return webgl ? <CampusWorld {...props} fallback={fallback} /> : fallback;
}

function CampusWorld({ events, school, onEventClick, fallback }: Parameters<typeof CampusWorldMap>[0]) {
  const { t, i18n } = useTranslation();
  const { language } = i18n;
  const { getSchoolName } = useSchoolDirectory();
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
  const { world, places, placed, failed } = useCampusWorld(school, shownEvents);
  const byPlace = placed?.byPlace;
  const surfaceRef = useRef<HTMLDivElement>(null);
  const surroundingsRef = useRef<HTMLDivElement>(null);
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const overlayRef = useRef<HTMLDivElement>(null);
  const sceneRef = useRef<CampusWorldScene | null>(null);
  const [sceneFailed, setSceneFailed] = useState(false);
  const [selectedId, setSelectedId] = useState<string | null>(null);

  // How much ground a pixel covers: from far out, places too close to tell apart share a pin.
  const [scale, setScale] = useState(0);
  const [campusSeen, setCampusSeen] = useState(true);
  const settings = controlBox.eventDiscovery.views.campus_world;
  const campusName = scale >= settings.campus_pin_metres_per_pixel ? getSchoolName(school) : null;
  const pins = useMemo(() => placed ? joinPlaces(placed, scale * settings.pin_reach_px, campusName) : [], [placed, scale, settings, campusName]);

  const [cover, setCover] = useState(NO_COVER);
  const pinsRef = useRef<MapPin[]>([]);
  const pickPin = useCallback((pinId: string) => {
    const pin = pinsRef.current.find(({ id }) => id === pinId);
    if (!pin) return;
    const [place] = pin.places;
    setSelectedId(pin.places.length === 1 ? place.id : null);
    if (pin.places.length === 1) sceneRef.current?.select(place, true);
    else if (pin.id === CAMPUS_PIN && pin.places.every(({ onCampus }) => onCampus)) sceneRef.current?.goHome();
    else sceneRef.current?.spread(pin.places);
  }, []);
  const closeCard = useCallback(() => setSelectedId(null), []);

  // The scene lives as long as its world; every callback it holds goes through refs or setters.
  useEffect(() => {
    if (!world || !places || !surfaceRef.current || !surroundingsRef.current || !canvasRef.current || !overlayRef.current) return;
    let scene: CampusWorldScene;
    try {
      scene = new CampusWorldScene({
        canvas: canvasRef.current,
        surface: surfaceRef.current,
        overlay: overlayRef.current,
        world,
        places,
        limits: { minDistance: settings.min_distance_metres, maxTilt: settings.max_tilt_degrees * DEG },
        surroundings: { container: surroundingsRef.current, language, tilesUrl: settings.tiles_url, glyphsUrl: settings.glyphs_url },
        slowFrameMs: settings.slow_frame_ms,
        reducedMotion: window.matchMedia("(prefers-reduced-motion: reduce)").matches,
        dark: isDarkMode,
        view: lastViewRef.current,
        inset: insetRef.current,
        onSelect: placeId => {
          setSelectedId(placeId);
          if (placeId) sceneRef.current?.select(places.get(placeId) ?? null, true);
        },
        onScale: setScale,
        onCampusSeen: setCampusSeen,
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
  }, [world, places, isDarkMode, language, settings]);

  const selectedEvents = (selectedId && byPlace?.get(selectedId)) || NO_EVENTS;
  const selectedPlace = selectedId ? placed?.places.get(selectedId) : undefined;
  const panelOpen = selectedEvents.length > 0;

  // These follow the scene too (isDarkMode or the language makes a new one), after the effect above has made it.
  // Only buildings holding events that pass the filters wear the event colours and are tappable.
  useEffect(() => {
    sceneRef.current?.setActivePlaces(byPlace?.keys() ?? []);
  }, [byPlace, world, isDarkMode, language]);
  useEffect(() => {
    sceneRef.current?.select(panelOpen && selectedPlace || null, false);
  }, [panelOpen, selectedPlace, isDarkMode, language]);
  // The place card covers part of the map, so the picked building moves clear of it.
  useEffect(() => {
    insetRef.current = panelOpen ? cover : NO_COVER;
    sceneRef.current?.setInset(insetRef.current);
  }, [panelOpen, cover, isDarkMode, language]);
  // Pins are this component's elements; the scene moves them every frame.
  useEffect(() => {
    pinsRef.current = pins;
    sceneRef.current?.setPins(pins);
  }, [pins, world, isDarkMode, language]);

  if (failed || sceneFailed) return fallback;
  if (!world || !places || !placed) return <EventViewSkeleton variant="world" />;

  return (
    <EventMapSurface variant="world" missing={placed.missing}>
      <div ref={surfaceRef} className="campus-world">
        <div ref={surroundingsRef} className="campus-world-surroundings" aria-hidden />
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {/* Only places holding events are named: "Student Life Centre (4)" up close, "SLC (4)" from afar. */}
          {pins.map(({ id, title, short, count, dot, places: joined }) => <CampusPin key={id} id={id} title={title} short={short} count={count} dot={dot} more={id === CAMPUS_PIN ? joined.filter(place => !place.onCampus).length : joined.length - 1} onPick={pickPin} />)}
        </div>
      </div>
      {selectedPlace && selectedEvents.length ? <CampusPlaceCard title={selectedPlace.title} note={selectedPlace.note} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={closeCard} onEventClick={onEventClick} onCover={setCover} /> : null}
      {campusSeen ? null : <div className="event-map-actions">
        <Button variant="outline" onClick={() => sceneRef.current?.goHome()}><GraduationCap />{t("events.views.backToCampus")}</Button>
      </div>}
      <div className="campus-world-credit">
        {TILE_CREDITS.map(({ name, href }) => <a key={href} href={href} target="_blank" rel="noreferrer">{name}</a>)}
        <a href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
      </div>
    </EventMapSurface>
  );
}

/**
 * A place's name over the map, or several places' ("Glendon Theatre and 3 more places (5)": the busiest, how many
 * more, and all their events), with a lit dot at its point when no lit building stands there. Pressing it picks the place at once, or goes in to where they stand apart, so the press
 * never reaches the map to pan it; a key press on a focused name clicks it. Memoised: a filter change redraws
 * only the names that changed.
 */
const CampusPin = memo(function CampusPin({ id, title, short, count, dot, more, onPick }: Pick<MapPin, "id" | "title" | "short" | "count" | "dot"> & { more: number; onPick: (pinId: string) => void }) {
  const { t } = useTranslation();
  const total = more ? ` ${t("events.views.andMorePlaces", { count: more })} (${count})` : ` (${count})`;
  return <Button activation="click" variant="ghost" className="campus-world-pin" data-campus-anchor={id} hidden aria-label={t(more ? "events.views.clusterNear" : "events.views.clusterAt", { count, location: title })}
    onPointerDown={event => {
      event.stopPropagation();
      if (event.button === 0) onPick(id);
    }}
    onClick={event => { if (event.detail === 0) onPick(id); }}>
    {dot ? <span className="campus-world-dot" /> : null}
    <span data-detail="near"><span>{title}</span>{total}</span>
    <span data-detail="far"><span>{short}</span>{total}</span>
  </Button>;
});
