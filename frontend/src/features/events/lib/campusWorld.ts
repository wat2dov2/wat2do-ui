import { pointInRing, projectToWorld, WORLD_STEP_METRES, type WorldPoint } from "@/features/events/lib/campusWorldGeometry";
import { placeMatcher, type CampusPlaceAlias } from "@/shared/lib/campusBuildings";
import type { Event } from "@/shared/types";

/**
 * A campus world file (`src/features/events/assets/campus-worlds/<school>.json`,
 * written by `scripts/campus-worlds/build-campus-world.mjs`). Coordinates are
 * flat [x, z, x, z, ...] lists in half metres.
 */
export interface CampusWorldAsset {
  /** The day of the OpenStreetMap snapshot. */
  snapshot: string;
  /** [latitude, longitude] of the world's (0, 0). */
  origin: [number, number];
  /** The campus in metres: [x0, z0, x1, z1]. The model runs on a little past it, then gives way to the map around it. */
  box: [number, number, number, number];
  /** The view the map opens on: metres and degrees. */
  home: { x: number; z: number; distance: number; tilt: number; heading: number };
  /** Buildings: outline, holes, height, base height, kind, look seed, name, place id, map label. */
  b: { o: number[]; i?: number[][]; h: number; m?: number; k: number; s: number; n?: string; id?: string; l?: string }[];
  /** Places that are not buildings, such as a lake, at a point in half metres. */
  p: { id: string; n: string; x: number; z: number; h: number }[];
  /** Ground areas by kind, each an outline then its holes. */
  a: Record<"water" | "wood" | "pitch" | "park" | "parking", number[][][]>;
  /** Lines by class: 0-4 roads from major to footpath, 5 waterways. */
  r: number[][][];
  /** Trees, as one flat point list. */
  t: number[];
}

/** A place events are pinned to: a campus building with a code, a landmark such as a lake, or a venue anywhere beyond the campus. */
export interface EventPlace {
  id: string;
  /** Its full name as OpenStreetMap gives it, such as "Student Life Centre (SLC)", or as a venue's event does, with its address. */
  name: string;
  /** What its pin says up close ("Student Life Centre") and from afar ("SLC"; a venue has no shorter name). */
  title: string;
  short: string;
  /** What its card says under its name: a building's code, or the rest of a venue's address. */
  note: string;
  onCampus: boolean;
  /** Where its pin stands: the outline's centre and its roof height, in metres. */
  x: number;
  z: number;
  top: number;
  /** Its index in the world's buildings, or -1 for a place that is not a building. */
  building: number;
  outline: WorldPoint[];
}


/** A flat half-metre list as metre points. */
export function worldRing(flat: readonly number[]): WorldPoint[] {
  const ring: WorldPoint[] = [];
  for (let i = 0; i < flat.length; i += 2) ring.push([flat[i] * WORLD_STEP_METRES, flat[i + 1] * WORLD_STEP_METRES]);
  return ring;
}

/** Every place in a world, by id. */
export function campusPlaces(world: CampusWorldAsset): Map<string, EventPlace> {
  const places = new Map<string, EventPlace>();
  world.b.forEach((building, index) => {
    if (!building.id) return;
    const outline = worldRing(building.o);
    const x = outline.reduce((sum, point) => sum + point[0], 0) / outline.length;
    const z = outline.reduce((sum, point) => sum + point[1], 0) / outline.length;
    const name = building.n ?? building.id;
    const short = building.l ?? building.id;
    places.set(building.id, { id: building.id, name, title: name.replace(/\s*\([^)]*\)\s*$/, "") || name, short, note: short, onCampus: true, x, z, top: building.h, building: index, outline });
  });
  for (const point of world.p) {
    places.set(point.id, { id: point.id, name: point.n, title: point.n, short: point.n, note: "", onCampus: true, x: point.x * WORLD_STEP_METRES, z: point.z * WORLD_STEP_METRES, top: point.h, building: -1, outline: [] });
  }
  return places;
}

/** The outlines of the world's buildings that are not places: a point inside one is at that building, not at a place nearby. */
export function otherBuildings(world: Pick<CampusWorldAsset, "b">): WorldPoint[][] {
  return world.b.filter(building => !building.id).map(building => worldRing(building.o));
}

/**
 * The building place at a point: the one whose outline holds it, else the
 * nearest corner within `snapMetres`, unless the point is inside another building.
 */
export function placeAtPoint(point: WorldPoint, places: Iterable<EventPlace>, others: readonly (readonly WorldPoint[])[], snapMetres: number): string | null {
  let nearest: string | null = null;
  let nearestDistance = snapMetres;
  for (const place of places) {
    if (!place.outline.length) continue;
    if (pointInRing(point[0], point[1], place.outline)) return place.id;
    for (const [x, z] of place.outline) {
      const distance = Math.hypot(x - point[0], z - point[1]);
      if (distance < nearestDistance) {
        nearest = place.id;
        nearestDistance = distance;
      }
    }
  }
  if (nearest && others.some(outline => pointInRing(point[0], point[1], outline))) return null;
  return nearest;
}

/** A venue's name in what an event says of its place, and the address after it: "Glendon Theatre, 2275 Bayview Ave" is at "Glendon Theatre". */
function venueName(location: string): Pick<EventPlace, "title" | "short" | "note"> {
  const title = location.split(/\s*[,(|]/, 1)[0] || location;
  return { title, short: title, note: location.slice(title.length).replace(/^[\s,(|]+|[\s)]+$/g, "") };
}

/** Events on the map: each place that has any, with its events in the order given, and how many events have no place (`missing`). */
export interface PlacedEvents {
  places: Map<string, EventPlace>;
  byPlace: Map<string, Event[]>;
  missing: number;
}

/**
 * Pins events to their places: the campus place an event's location names,
 * else the one at the point the feed geocoded it to, else a venue at that
 * point, however far from the campus. Points within `snapMetres` of a venue
 * are that venue. An event none of these finds (online, or no exact place yet)
 * is `missing`.
 * The aliases name buildings (the school's building table); a place that is
 * not a building, such as a lake, is named by its own name.
 */
export function placeEvents(
  events: readonly Event[],
  world: Pick<CampusWorldAsset, "origin" | "box">,
  campus: Map<string, EventPlace>,
  others: readonly (readonly WorldPoint[])[],
  aliases: readonly CampusPlaceAlias[],
  snapMetres: number,
): PlacedEvents {
  const [x0, z0, x1, z1] = world.box;
  const landmarks = [...campus.values()].filter(place => place.building < 0).map(place => [place.name, place.id] as const);
  const known: CampusPlaceAlias[] = [...aliases, ...landmarks].filter(([, id]) => campus.has(id));
  const placeNamedIn = placeMatcher(known);
  const places = new Map<string, EventPlace>();
  const byPlace = new Map<string, Event[]>();
  const venues: EventPlace[] = [];
  let missing = 0;
  for (const event of events) {
    const location = event.location?.trim() ?? "";
    const coordinates = event.map_coordinates;
    const point = coordinates && projectToWorld(coordinates[1], coordinates[0], world.origin);
    const placeId = placeNamedIn(location) ?? (point ? placeAtPoint(point, campus.values(), others, snapMetres) : null);
    let place = placeId ? campus.get(placeId) : undefined;
    if (!place && point) {
      const [x, z] = point;
      place = venues.find(venue => Math.hypot(venue.x - x, venue.z - z) < snapMetres);
      if (!place) {
        place = { id: `venue:${coordinates.join(",")}`, name: location, ...venueName(location), onCampus: x > x0 && x < x1 && z > z0 && z < z1, x, z, top: 0, building: -1, outline: [] };
        venues.push(place);
      }
    }
    if (!place) {
      missing += 1;
      continue;
    }
    places.set(place.id, place);
    const placed = byPlace.get(place.id);
    if (placed) placed.push(event);
    else byPlace.set(place.id, [event]);
  }
  return { places, byPlace, missing };
}

/** One pin on the map: a place, or several too close to tell apart from so far out. */
export interface MapPin extends Pick<EventPlace, "id" | "title" | "short" | "x" | "z" | "top"> {
  /** Every place it stands for, the one it stands at first. */
  places: EventPlace[];
  /** How many events they hold together. */
  count: number;
  /** Whether a lit dot marks it, having no lit building of its own. */
  dot: boolean;
}

/**
 * The map's pins: venues within `reach` metres of a busier one share its pin,
 * so every event stays counted however far out the reader is. From too far
 * out for its buildings the campus is one pin too, named `campusName`, and
 * venues near it join it; without that name each building keeps its own.
 */
export function joinPlaces({ places, byPlace }: PlacedEvents, reach: number, campusName: string | null): MapPin[] {
  const eventsAt = (place: EventPlace) => byPlace.get(place.id)?.length ?? 0;
  const pinOf = (group: EventPlace[]): MapPin => {
    const { id, title, short, x, z, top } = group[0];
    return { id, title, short, x, z, top, places: group, count: group.reduce((sum, place) => sum + eventsAt(place), 0), dot: group.length > 1 || group[0].building < 0 };
  };
  const busiestFirst = [...places.values()].sort((a, b) => eventsAt(b) - eventsAt(a));
  const campus = busiestFirst.filter(place => place.onCampus);
  const groups: EventPlace[][] = campusName && campus.length ? [campus] : [];
  const campusGroup = groups[0];
  for (const venue of busiestFirst.filter(place => !place.onCampus)) {
    const near = groups.find(([{ x, z }]) => Math.hypot(x - venue.x, z - venue.z) < reach);
    if (near) near.push(venue);
    else groups.push([venue]);
  }
  const pins = groups.map(group => group === campusGroup ? { ...pinOf(group), id: CAMPUS_PIN, title: campusName!, short: campusName!, dot: true } : pinOf(group));
  return campusName ? pins : [...campus.map(place => pinOf([place])), ...pins];
}

/** The id of the pin the whole campus shares from far out. */
export const CAMPUS_PIN = "campus";
