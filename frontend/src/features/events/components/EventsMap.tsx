import { useMemo, useRef, useState } from "react";
import type { LngLatBounds } from "maplibre-gl";
import Map, { Source, Layer, Marker, NavigationControl, type MapRef } from "react-map-gl/maplibre";
import "maplibre-gl/dist/maplibre-gl.css";
import { useTranslation } from "react-i18next";
import { useEventMap } from "@/features/events/hooks/useEventMap";
import { EventMapSurface } from "@/features/events/components/EventViewSurface";
import { useEventMapMarkers } from "@/features/events/hooks/useEventMapMarkers";
import { EventMapMarker, EventMapSelectionPanel, SeeAllOnMapButton, useGoingEventIds } from "@/features/events/components/EventMapSelection";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { GraduationCap } from "lucide-react";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { controlBox } from "@/shared/config/controlBox";
import { EmptyState } from "@/shared/feedback";
import { Button } from "@/shared/ui/button";
import { useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import type { Event } from "@/shared/types";

// Without a fixed compact setting, credits show in full on wide maps and behind
// an ⓘ button on maps 640px wide or narrower.
const CREDITS = {};

/** MapLibre opens narrow credits on load, over Back to campus; they start behind their ⓘ button instead. */
function collapseCredits(container: HTMLElement) {
  container.querySelector(".maplibregl-compact-show")?.classList.remove("maplibregl-compact-show");
}

/**
 * The events at their places anywhere in the world, on a flat map. It opens on
 * the campus, with a button that fits every pin when some lie outside that
 * view. Opened from the 3D campus (`onBackToCampus` returns there), it is there
 * for the places the campus does not have, so it opens on every pin.
 */
export function EventsMap({ events, school, onEventClick, onBackToCampus }: {
  events: Event[];
  school: string;
  onEventClick: (event: Event) => void;
  onBackToCampus?: () => void;
}) {
  const { t } = useTranslation();
  const mobile = useMobileClickActivation();
  const { isDarkMode } = useDarkMode();
  const { venues, center, missing } = useEventMap(events, school);
  const goingIds = useGoingEventIds();
  const mapRef = useRef<MapRef>(null);
  const mapLoaded = useRef(false);
  const { markers, refreshMarkers } = useEventMapMarkers(mapRef, venues);
  const [mapFailed, setMapFailed] = useState(false);
  const [openingView, setOpeningView] = useState<LngLatBounds | null>(null);
  const [selectedIds, setSelectedIds] = useState<number[]>([]);
  const selectedEvents = venues.flatMap(venue => venue.events).filter(event => selectedIds.includes(event.id));
  const selectedLocation = selectedEvents[0]?.location?.trim() ?? "";
  const selectedHeading = t(selectedEvents.every(event => event.location?.trim().toLocaleLowerCase() === selectedLocation.toLocaleLowerCase()) ? "events.views.clusterAt" : "events.views.clusterNear", { count: selectedEvents.length, location: selectedLocation });
  const settings = controlBox.eventDiscovery.views;
  const data = useMemo(() => ({
    type: "FeatureCollection" as const,
    features: venues.map(venue => ({
      type: "Feature" as const,
      geometry: { type: "Point" as const, coordinates: venue.coordinates },
      properties: { venue: venue.coordinates.join(",") },
    })),
  }), [venues]);

  const everyPin = useMemo(() => {
    const longitudes = venues.map(venue => venue.coordinates[0]);
    const latitudes = venues.map(venue => venue.coordinates[1]);
    const edge = settings.map_marker_viewport_padding_px;
    return {
      bounds: [Math.min(...longitudes), Math.min(...latitudes), Math.max(...longitudes), Math.max(...latitudes)] as [number, number, number, number],
      // The filter bar and the map's buttons float over its top, and its bottom reaches below the fold, so the pins keep twice as far from both.
      options: { padding: { top: 2 * edge, right: edge, bottom: 2 * edge, left: edge }, maxZoom: settings.map_initial_zoom },
    };
  }, [venues, settings]);
  const pinsOutsideOpeningView = openingView !== null && venues.some(venue => !openingView.contains(venue.coordinates));

  const mapStyle = isDarkMode ? settings.map_dark_style : settings.map_style;

  if (!center || mapFailed) return <EmptyState title={t("events.views.mapFailed")} action={<Button variant="outline" onClick={() => setMapFailed(false)}>{t("common.tryAgain")}</Button>} />;

  return (
    <EventMapSurface variant={hasCampusWorld(school) ? "world" : "map"} missing={missing}>
      <Map
        ref={mapRef}
        initialViewState={onBackToCampus && venues.length > 0
          ? { bounds: everyPin.bounds, fitBoundsOptions: everyPin.options }
          : { longitude: center[0], latitude: center[1], zoom: settings.map_initial_zoom }}
        mapStyle={mapStyle}
        attributionControl={CREDITS}
        onLoad={event => { mapLoaded.current = true; setOpeningView(event.target.getBounds()); collapseCredits(event.target.getContainer()); void refreshMarkers(); }}
        onMoveEnd={() => { void refreshMarkers(); }}
        onResize={() => { void refreshMarkers(); }}
        // After a jump between zooms the last one's clusters linger beside the new pins; a map at rest holds only its own.
        onIdle={() => { void refreshMarkers(); }}
        onSourceData={event => { if (event.sourceId === "events" && event.isSourceLoaded) void refreshMarkers(); }}
        onError={event => {
          // Source/tile errors may arrive before load. Keep that map alive so
          // it can finish rendering; only initialization/style failures
          // can replace the entire viewport with its retry state.
          const error = event.error as { url?: string };
          if (!mapLoaded.current && (event.target === null || error.url === mapStyle)) setMapFailed(true);
        }}
        cursor="pointer"
        // Every map sits in a scrolling page: zoom needs Ctrl/⌘ or two fingers so the map never traps page scroll.
        cooperativeGestures
      >
        <NavigationControl position="top-right" />
        <Source id="events" type="geojson" data={data} cluster clusterRadius={settings.map_cluster_radius} clusterMaxZoom={settings.map_cluster_max_zoom}>
          <Layer id="event-marker-source" type="circle" paint={{ "circle-radius": 0, "circle-opacity": 0 }} />
        </Source>
        {markers.map(marker => <Marker key={marker.id} longitude={marker.coordinates[0]} latitude={marker.coordinates[1]}>
          <EventMapMarker events={marker.events} goingIds={goingIds} label={marker.events.map(event => event.title).join(", ")} onSelect={() => {
            if (marker.events.length === 1) onEventClick(marker.events[0]);
            else setSelectedIds(marker.events.map(event => event.id));
          }} />
        </Marker>)}
      </Map>
      <div className="event-map-actions">
        <Button variant="outline" onClick={onBackToCampus ?? (() => mapRef.current?.flyTo({ center, zoom: settings.map_initial_zoom }))}>
          <GraduationCap />{t("events.views.backToCampus")}
        </Button>
        {pinsOutsideOpeningView ? <SeeAllOnMapButton count={events.length - missing} onClick={() => mapRef.current?.fitBounds(everyPin.bounds, everyPin.options)} /> : null}
      </div>
      <EventMapSelectionPanel heading={selectedHeading} events={selectedEvents} school={school} goingIds={goingIds} mobile={mobile} onClose={() => setSelectedIds([])} onEventClick={onEventClick} />
    </EventMapSurface>
  );
}
