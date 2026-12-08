import { pointInRing, projectToWorld, WORLD_STEP_METRES, type WorldPoint } from "@/features/events/lib/campusWorldGeometry";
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
  /** The camera's pan box in metres: [x0, z0, x1, z1]. */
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

/** A place events can be pinned to: a campus building with a code, or a landmark such as a lake. */
export interface CampusPlace {
  id: string;
  /** Its full name as OpenStreetMap gives it, such as "Student Life Centre (SLC)". */
  name: string;
  /** What its pin says up close ("Student Life Centre") and from afar ("SLC"). */
  title: string;
  short: string;
  /** Where its pin stands: the outline's centre and its roof height, in metres. */
  x: number;
  z: number;
  top: number;
  /** Its index in the world's buildings, or -1 for a place that is not a building. */
  building: number;
  outline: WorldPoint[];
}

/** A word in an event's location and the place it names. */
export type CampusPlaceAlias = readonly [text: string, placeId: string];

/** A flat half-metre list as metre points. */
export function worldRing(flat: readonly number[]): WorldPoint[] {
  const ring: WorldPoint[] = [];
  for (let i = 0; i < flat.length; i += 2) ring.push([flat[i] * WORLD_STEP_METRES, flat[i + 1] * WORLD_STEP_METRES]);
  return ring;
}

/** Every place in a world, by id. */
export function campusPlaces(world: CampusWorldAsset): Map<string, CampusPlace> {
  const places = new Map<string, CampusPlace>();
  world.b.forEach((building, index) => {
    if (!building.id) return;
    const outline = worldRing(building.o);
    const x = outline.reduce((sum, point) => sum + point[0], 0) / outline.length;
    const z = outline.reduce((sum, point) => sum + point[1], 0) / outline.length;
    const name = building.n ?? building.id;
    places.set(building.id, { id: building.id, name, title: name.replace(/\s*\([^)]*\)\s*$/, "") || name, short: building.l ?? building.id, x, z, top: building.h, building: index, outline });
  });
  for (const point of world.p) {
    places.set(point.id, { id: point.id, name: point.n, title: point.n, short: point.n, x: point.x * WORLD_STEP_METRES, z: point.z * WORLD_STEP_METRES, top: point.h, building: -1, outline: [] });
  }
  return places;
}

/**
 * Finds the place a location's text names, or null. A short all-capital alias
 * (a building code such as "DC" or "E7") must stand as its own word and match
 * its case; any other alias matches anywhere, in any case. The alias that
 * starts first wins, and of two starting together, the longer. The aliases are
 * read once, here, not again for every location: lowercasing them per event
 * took 13 ms of every filter change in Safari.
 */
export function placeMatcher(aliases: readonly CampusPlaceAlias[]): (text: string) => string | null {
  const prepared = aliases.map(([alias, placeId]) => ({ alias, placeId, code: isBuildingCode(alias), lower: alias.toLocaleLowerCase() }));
  return text => {
    const lower = text.toLocaleLowerCase();
    let best: { start: number; length: number; placeId: string } | null = null;
    for (const { alias, placeId, code, lower: aliasLower } of prepared) {
      const start = code ? codeIndex(text, alias) : lower.indexOf(aliasLower);
      if (start < 0) continue;
      if (!best || start < best.start || (start === best.start && alias.length > best.length)) best = { start, length: alias.length, placeId };
    }
    return best?.placeId ?? null;
  };
}

const isBuildingCode = (alias: string) => alias.length <= 5 && alias === alias.toUpperCase();

/** Where `code` first stands as its own word in `text` (no letter on either side), or -1. */
function codeIndex(text: string, code: string): number {
  for (let start = text.indexOf(code); start >= 0; start = text.indexOf(code, start + 1)) {
    const before = text[start - 1] ?? "";
    const after = text[start + code.length] ?? "";
    if (!/[A-Za-z]/.test(before) && !/[A-Za-z]/.test(after)) return start;
  }
  return -1;
}

/** The building place at a point: the one whose outline holds it, else the nearest corner within `snapMetres`. */
export function placeAtPoint(point: WorldPoint, places: Iterable<CampusPlace>, snapMetres: number): string | null {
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
  return nearest;
}

/**
 * The events at each place, in the order given: each is pinned by the place
 * its location names, else by the point the feed geocoded it to; one neither
 * finds (online, off campus, a place the world lacks) is left off the map.
 * Every place id doubles as an alias of itself.
 */
export function placeEvents(
  events: readonly Event[],
  world: Pick<CampusWorldAsset, "origin">,
  places: Map<string, CampusPlace>,
  aliases: readonly CampusPlaceAlias[],
  snapMetres: number,
): Map<string, Event[]> {
  const known: CampusPlaceAlias[] = [...aliases, ...[...places.keys()].map(id => [id, id] as const)].filter(([, id]) => places.has(id));
  const placeNamedIn = placeMatcher(known);
  const byPlace = new Map<string, Event[]>();
  for (const event of events) {
    const coordinates = event.map_coordinates;
    const placeId = placeNamedIn(event.location?.trim() ?? "")
      ?? (coordinates ? placeAtPoint(projectToWorld(coordinates[1], coordinates[0], world.origin), places.values(), snapMetres) : null);
    if (!placeId) continue;
    const placed = byPlace.get(placeId);
    if (placed) placed.push(event);
    else byPlace.set(placeId, [event]);
  }
  return byPlace;
}
