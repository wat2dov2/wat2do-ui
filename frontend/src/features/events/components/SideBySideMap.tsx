import { useCallback, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { useTranslation } from "react-i18next";
import { CampusPin, supportsWebGL2 } from "@/features/events/components/CampusWorldMap";
import { EventViewSkeleton, EventViewSurface } from "@/features/events/components/EventViewSurface";
import { useCampusWorld } from "@/features/events/hooks/useCampusWorld";
import { useCampusWorldScene } from "@/features/events/hooks/useCampusWorldScene";
import type { WorldView } from "@/features/events/lib/campusWorldGeometry";
import { chosenMapPlaces, mapFocus, toggleMapPlace } from "@/features/events/lib/sideBySideMap";
import type { LocationOption } from "@/features/search/api/searchService";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event } from "@/shared/types";
import { formatCardDate, formatCardTime } from "@/shared/utils/date";
import "./campus-world-map.css";

interface SideBySideMapProps {
  school: string;
  /** What every filter but the location keeps: each building holding one is named and can be picked. */
  events: Event[];
  /** The location filter, which pressing a building toggles that building in. */
  selectedLocations: string[];
  locationOptions: LocationOption[];
  onLocationsChange: (locations: string[]) => void;
  /** The event the details drawer shows, flown to with a callout; null while it is closed. */
  shownEvent: Event | null;
}

/**
 * The school's 3D campus beside the events grid. The filters drive both: the
 * buildings named are those holding events every filter but the location keeps,
 * and the buildings the location filter picked stand out, flown to as they are
 * picked. Pressing a building toggles it in the location filter, so the grid
 * shows its events and the location chip names it. The event open in the drawer
 * is flown to with a callout over its building, or noted as not on the map;
 * closing the drawer flies back to where the map was.
 */
export function SideBySideMap(props: SideBySideMapProps) {
  const [webgl] = useState(supportsWebGL2);
  return webgl ? <SideBySideWorld {...props} /> : <MapUnavailable />;
}

function MapUnavailable() {
  const { t } = useTranslation();
  return <EventViewSurface variant="beside" data-hides-back-to-top><p className="campus-world-note">{t("events.views.mapFailed")}</p></EventViewSurface>;
}

function SideBySideWorld({ school, events, selectedLocations, locationOptions, onLocationsChange, shownEvent }: SideBySideMapProps) {
  const { t } = useTranslation();
  // A filter shows on the grid at once; the map follows in the background, as the map view does.
  const mapEvents = useDeferredValue(events);
  const { world, places, placeOf, byPlace, failed } = useCampusWorld(school, mapEvents);
  const chosen = useMemo(() => byPlace ? chosenMapPlaces(selectedLocations, byPlace) : [], [selectedLocations, byPlace]);
  const focus = mapFocus(shownEvent, placeOf);
  const focusPlaceId = focus?.placeId ?? null;

  const togglePlace = useCallback((placeId: string) => {
    onLocationsChange(toggleMapPlace(selectedLocations, byPlace?.get(placeId) ?? [], locationOptions));
  }, [onLocationsChange, selectedLocations, byPlace, locationOptions]);
  const { surfaceRef, canvasRef, overlayRef, currentScene, dark, failed: sceneFailed } = useCampusWorldScene({
    world,
    places,
    onSelect: placeId => {
      if (placeId) togglePlace(placeId);
    },
  });

  // Only buildings holding events every filter but the location keeps wear the event colours and can be pressed.
  useEffect(() => {
    currentScene()?.setActivePlaces(byPlace?.keys() ?? []);
  }, [currentScene, byPlace, world, dark]);

  // What the map shows: the open event's building, flown to, else the buildings the location filter picked,
  // flown to when the filter changes. Closing the drawer flies back to the filter's buildings, or with none
  // picked, to where the map stood before it opened.
  const appliedLocations = useRef<string | null>(null);
  const appliedFocus = useRef<string | null>(null);
  const viewBeforeFocus = useRef<WorldView | null>(null);
  const focusKey = focus ? `${focus.event.id}:${focusPlaceId ?? ""}` : null;
  useEffect(() => {
    const scene = currentScene();
    if (!scene) return;
    const locations = selectedLocations.join("\n");
    // The first look at a scene counts as a change, so kept filters open on their buildings.
    const locationsChanged = appliedLocations.current !== locations;
    appliedLocations.current = locations;
    const focusChanged = appliedFocus.current !== focusKey;
    appliedFocus.current = focusKey;
    if (focusKey !== null) {
      viewBeforeFocus.current ??= scene.currentView();
      if (focusPlaceId) scene.select([focusPlaceId], focusChanged);
      else scene.select(chosen, false);
      return;
    }
    const before = viewBeforeFocus.current;
    viewBeforeFocus.current = null;
    scene.select(chosen, (locationsChanged || focusChanged) && chosen.length > 0);
    if (before && chosen.length === 0) scene.flyTo(before);
  }, [currentScene, world, dark, selectedLocations, chosen, focusKey, focusPlaceId]);

  // Pins and labels are this component's elements; the scene moves them every frame.
  useEffect(() => {
    currentScene()?.refreshAnchors();
  });

  if (failed || sceneFailed) return <MapUnavailable />;
  if (!world || !places || !byPlace) return <EventViewSkeleton variant="beside" />;

  const pins = new Map(byPlace);
  // The open event's building is named while the filters leave it out, holding that event alone.
  if (focus && focusPlaceId && !pins.has(focusPlaceId)) pins.set(focusPlaceId, [focus.event]);

  return (
    <EventViewSurface variant="beside" aria-label={t("events.views.map")} data-hides-back-to-top>
      <div ref={surfaceRef} className="campus-world">
        <canvas ref={canvasRef} className="campus-world-canvas" tabIndex={0} aria-label={t("events.views.campusWorld")} />
        <div ref={overlayRef} className="campus-world-overlay">
          {[...pins].map(([placeId, placed]) => {
            const place = places.get(placeId);
            return place ? <CampusPin key={placeId} place={place} count={placed.length} onPick={togglePlace} callout={focus && placeId === focusPlaceId ? <EventCallout event={focus.event} /> : undefined} /> : null;
          })}
        </div>
      </div>
      {focus && !focusPlaceId ? <p className="campus-world-note" role="status">{t("events.views.notOnCampusMap")}</p> : null}
      <a className="campus-world-credit" href="https://www.openstreetmap.org/copyright" target="_blank" rel="noreferrer">{t("events.views.mapCredit")}</a>
    </EventViewSurface>
  );
}

/** The open event over its building: its title, when and where, as its card says them. */
function EventCallout({ event }: { event: Event }) {
  const { i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const timezone = getSchoolTimezone(event.school);
  return (
    <span className="campus-world-callout" aria-hidden="true">
      <strong>{event.title}</strong>
      <span>{[formatCardDate(event, timezone, i18n.language), formatCardTime(event, timezone, i18n.language)].filter(Boolean).join(", ")}</span>
      {event.location ? <span>{event.location}</span> : null}
    </span>
  );
}
