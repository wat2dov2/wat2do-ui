import { useMemo } from "react";
import { campusCenter, type CampusCenter } from "@/shared/campus/campusLocations";
import type { Event } from "@/shared/types";

export type MapCoordinates = CampusCenter;

export interface EventMapVenue {
  coordinates: MapCoordinates;
  events: Event[];
}

/**
 * Group events by the coordinates the feed stores with each one; the original location is display text.
 * `missing` counts the events without any (online, or no exact place yet).
 */
export function useEventMap(events: Event[], schoolSlug: string) {
  const center = campusCenter(schoolSlug) ?? undefined;
  const venues = useMemo(() => {
    const byCoordinates = new Map<string, EventMapVenue>();
    for (const event of events) {
      const coordinates = event.map_coordinates;
      if (!coordinates) continue;
      const key = coordinates.join(",");
      const venue = byCoordinates.get(key);
      if (venue) venue.events.push(event);
      else byCoordinates.set(key, { coordinates: [coordinates[0], coordinates[1]], events: [event] });
    }
    return [...byCoordinates.values()];
  }, [events]);
  const missing = useMemo(() => events.filter(event => !event.map_coordinates).length, [events]);
  return { venues, center, missing };
}
