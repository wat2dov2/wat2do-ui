import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import {
  chooseLocations,
  eventLocationValue,
  isAtChosenLocation,
  locationChoiceKey,
  type LocationOption,
} from "@/features/search/api/searchService";
import type { Event } from "@/shared/types";

/**
 * Wide enough for the events grid and the 3D campus map side by side: Tailwind's
 * `lg` (64rem), where the site's desktop layout starts (the top bar's `nav:`).
 * Narrower, the page is the one it always was, and the map beside it is never
 * downloaded.
 */
export const SIDE_BY_SIDE_MEDIA = "(min-width: 64rem)";

/**
 * Whether the events page shows its grid beside the school's 3D campus map: on
 * a wide screen, at a school with a campus world, for an account the API lets
 * see it while it is tried out (`/users/me` `side_by_side_map`).
 */
export function showsSideBySideMap({ wide, school, allowed }: { wide: boolean; school: string; allowed: boolean }): boolean {
  return wide && allowed && hasCampusWorld(school);
}

/**
 * The location filter after a press on a place on the map: the place's events
 * (every filter but the location keeps them) name what to pick, a building or
 * their own place's text. A place the filter holds is unpicked; any other is
 * added, so All becomes just that place, and unpicking the last one is All again.
 */
export function toggleMapPlace(
  selected: readonly string[],
  eventsAtPlace: readonly Event[],
  options: readonly LocationOption[],
): string[] {
  const values = new Map<string, string>();
  for (const event of eventsAtPlace) {
    const value = eventLocationValue(event);
    if (value) values.set(locationChoiceKey(value), value);
  }
  if (values.size === 0) return [...selected];
  const chosen = new Set(selected.map(locationChoiceKey));
  const picked = [...values.keys()].some(key => chosen.has(key));
  return chooseLocations(selected, [...values.values()], !picked, options, true);
}

/** The map places the location filter holds: each with an event at a chosen place. None when it holds every place (All). */
export function chosenMapPlaces(selected: readonly string[], byPlace: ReadonlyMap<string, readonly Event[]>): string[] {
  if (selected.length === 0) return [];
  const chosen = new Set(selected.map(locationChoiceKey));
  return [...byPlace].filter(([, events]) => events.some(event => isAtChosenLocation(event, chosen))).map(([placeId]) => placeId);
}

/**
 * What the map shows of the event open in the drawer: its place, flown to with
 * a callout, or that it is not on the map (online, off campus, no place yet).
 */
export function mapFocus(event: Event | null, placeOf: ((event: Event) => string | null) | null): { event: Event; placeId: string | null } | null {
  if (!event || !placeOf) return null;
  return { event, placeId: placeOf(event) };
}
