/**
 * The 3D campus world's coordinates: metres around the campus origin, x east
 * and z south, the way `scripts/campus-worlds/build-campus-world.mjs` writes
 * every world. The build script imports this module too, so the world and the
 * events placed on it share one projection. They lie on one flat map of the
 * whole Earth (Mercator, true to scale at the campus), the one the streets
 * around the campus are drawn on, so a point anywhere has its place on it.
 * No imports: Node runs it as is.
 */

/** Every coordinate in a world file is in half metres. */
export const WORLD_STEP_METRES = 0.5;

export type WorldPoint = readonly [x: number, z: number];

const DEG = Math.PI / 180;

/** Metres per degree of longitude and latitude at the origin's latitude. */
function metresPerDegree(originLatitude: number): [number, number] {
  const latitude = originLatitude * DEG;
  return [
    111412.84 * Math.cos(latitude) - 93.5 * Math.cos(3 * latitude),
    111132.92 - 559.82 * Math.cos(2 * latitude) + 1.175 * Math.cos(4 * latitude),
  ];
}

/** A latitude as Mercator stretches it: degrees that grow with the distance from the equator. */
const stretched = (latitude: number) => Math.asinh(Math.tan(latitude * DEG)) / DEG;

/** World metres per degree of longitude, and per stretched degree of latitude. */
function metresPerStretchedDegree(origin: readonly [number, number]): [number, number] {
  const [lonMetres, latMetres] = metresPerDegree(origin[0]);
  return [lonMetres, latMetres * Math.cos(origin[0] * DEG)];
}

/** A latitude and longitude as world metres around `origin` ([latitude, longitude]), the short way round the Earth. */
export function projectToWorld(latitude: number, longitude: number, origin: readonly [number, number]): WorldPoint {
  const [lonMetres, latMetres] = metresPerStretchedDegree(origin);
  const east = longitude - origin[1];
  return [(east - 360 * Math.round(east / 360)) * lonMetres, -(stretched(latitude) - stretched(origin[0])) * latMetres];
}

/** The latitude and longitude of a point in world metres. */
export function worldToLatLon(x: number, z: number, origin: readonly [number, number]): [latitude: number, longitude: number] {
  const [lonMetres, latMetres] = metresPerStretchedDegree(origin);
  return [Math.atan(Math.sinh((stretched(origin[0]) - z / latMetres) * DEG)) / DEG, origin[1] + x / lonMetres];
}

/** The flat map of the whole Earth in world metres: how far it is once around, and its north and south edges. */
export interface EarthMap {
  width: number;
  north: number;
  south: number;
}

export function earthMap(origin: readonly [number, number]): EarthMap {
  const [lonMetres, latMetres] = metresPerStretchedDegree(origin);
  const equator = stretched(origin[0]) * latMetres;
  return { width: 360 * lonMetres, north: equator - 180 * latMetres, south: equator + 180 * latMetres };
}

/**
 * The web map zoom (512 px tiles) that shows the ground as large as a camera does from `distance` with this focal length.
 * A web map takes the Earth for a sphere, so it has one scale where the world has two, 0.35% apart at most: it gets the one between.
 */
export function webMapZoom(distance: number, focal: number, origin: readonly [number, number]): number {
  const [lonMetres, latMetres] = metresPerStretchedDegree(origin);
  return Math.log2(360 * Math.sqrt(lonMetres * latMetres) * focal / (512 * distance));
}

/** Whether a point lies inside a closed ring (even-odd rule). */
export function pointInRing(x: number, z: number, ring: readonly WorldPoint[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [ax, az] = ring[i];
    const [bx, bz] = ring[j];
    if ((az > z) !== (bz > z) && x < (bx - ax) * (z - az) / (bz - az) + ax) inside = !inside;
  }
  return inside;
}

/** Where the camera looks from: its target on the ground, distance, tilt from straight down and heading (radians, 0 faces north). */
export interface WorldView {
  x: number;
  z: number;
  distance: number;
  tilt: number;
  heading: number;
}

export interface WorldViewLimits {
  minDistance: number;
  /** Radians from straight down. */
  maxTilt: number;
  earth: EarthMap;
  /** The map on screen, in pixels, how far the camera stands from it to see it at that size (its focal length), and how far down of its middle the view is centred. */
  screen: { width: number; height: number; focal: number; down: number };
}

/** Never quite straight down, so the heading stays defined. */
const MIN_TILT = 0.02;
/** The furthest view shows this much of the Earth across the map, so its edges stay out of sight at that tilt too. */
const WHOLE_EARTH = 0.99;
/** The camera may tilt fully over a campus; from here out it stands ever straighter, and looks straight down on a whole country. */
const FULL_TILT_DISTANCE = 3200;
const STRAIGHT_DOWN_DISTANCE = 400_000;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** The nearest view there is: anywhere on Earth, out to all of it, with the tilt in range. Heading is free. */
export function clampView(view: WorldView, { minDistance, maxTilt, earth, screen }: WorldViewLimits): WorldView {
  const distance = clamp(view.distance, minDistance, WHOLE_EARTH * screen.focal * earth.width / Math.max(screen.width, screen.height));
  // How far north of the centre the ground lies that shows this many pixels over it, at the tilt the whole Earth is seen at.
  const north = (pixels: number) => distance * (Math.cos(MIN_TILT) * Math.tan(Math.atan(pixels / screen.focal) + MIN_TILT) - Math.sin(MIN_TILT));
  return {
    x: view.x,
    z: clamp(view.z, earth.north + north(screen.height / 2 + screen.down), earth.south + north(screen.down - screen.height / 2)),
    distance,
    tilt: clamp(view.tilt, MIN_TILT, maxTilt),
    heading: view.heading,
  };
}

/** The tilt a view is drawn at: its own, or less when it looks from too far out for it. Coming back in brings its own tilt back. */
export function drawnTilt({ tilt, distance }: WorldView, maxTilt: number): number {
  const out = Math.log(distance / FULL_TILT_DISTANCE) / Math.log(STRAIGHT_DOWN_DISTANCE / FULL_TILT_DISTANCE);
  return Math.min(tilt, Math.max(MIN_TILT, maxTilt * (1 - Math.max(0, out))));
}

/** How a flight trades zooming out against moving across (van Wijk and Nuij's rho, as MapLibre flies). */
const FLIGHT_CURVE = 1.42;

/**
 * The way between two views far apart: out, across and in again, so the reader
 * sees where they go (van Wijk and Nuij, "Smooth and efficient zooming and
 * panning"). `length` grows with how far apart they look; `at` takes 0 to 1.
 */
export function flightBetween(from: WorldView, to: WorldView): { length: number; at: (progress: number) => WorldView } {
  const across = Math.hypot(to.x - from.x, to.z - from.z);
  const zoom = Math.log(to.distance / from.distance);
  const curve = FLIGHT_CURVE * FLIGHT_CURVE;
  const straight = across < 1e-3 * Math.min(from.distance, to.distance);
  const steepness = (end: number, sign: number) => -Math.asinh((to.distance ** 2 - from.distance ** 2 + sign * curve * curve * across * across) / (2 * end * curve * across));
  const start = straight ? 0 : steepness(from.distance, 1);
  const length = straight ? Math.abs(zoom) / FLIGHT_CURVE : (steepness(to.distance, -1) - start) / FLIGHT_CURVE;
  return {
    length,
    at: progress => {
      const s = progress * length * FLIGHT_CURVE;
      const moved = straight ? progress : from.distance / curve * (Math.cosh(start) * Math.tanh(s + start) - Math.sinh(start)) / across;
      return {
        x: from.x + (to.x - from.x) * moved,
        z: from.z + (to.z - from.z) * moved,
        distance: straight ? from.distance * Math.exp(zoom * progress) : from.distance * Math.cosh(start) / Math.cosh(s + start),
        tilt: from.tilt + (to.tilt - from.tilt) * progress,
        heading: from.heading + (to.heading - from.heading) * progress,
      };
    },
  };
}

/** A name to lay over the map, and the point it names. */
export interface NameToPlace {
  x: number;
  y: number;
  width: number;
  height: number;
  /** A dot marks the point, so names stand clear of it. */
  dot: boolean;
  /** Where it stood a moment ago (see `PlacedName`). */
  spot?: number;
}
export interface PlacedName {
  left: number;
  top: number;
  /** Which of the places around its point it took, best first. */
  spot: number;
}

/** Half the size of a pin's dot, in pixels. */
const DOT = 7;
/** Names stand this far from each other, and move to a better spot only with this much room there, so none flickers between two. */
const NAME_ROOM = 3, NAME_ROOM_TO_MOVE = 8;
/** The places around a point, best first: over it (centred, then to either side), beside it, under it; then all of them again further out. */
const NAME_SPOTS = 6, NAME_SPOT_STEP = 10;

/**
 * Lays names over a map of this size so that no two touch, none covers a dot
 * and all are whole: each at the best spot around its point that the names
 * before it left free, or null when the map is full.
 */
export function placeNames(names: readonly NameToPlace[], mapWidth: number, mapHeight: number): (PlacedName | null)[] {
  const taken: { left: number; top: number; right: number; bottom: number }[] = [];
  const dots = names.map(({ x, y, dot }) => dot ? { left: x - DOT, top: y - DOT, right: x + DOT, bottom: y + DOT } : null);
  const spots = NAME_SPOTS * Math.ceil(Math.max(mapWidth, mapHeight) / NAME_SPOT_STEP);
  return names.map(({ x, y, width, height, dot, spot: last = 0 }, index) => {
    for (let spot = 0; spot < spots; spot += 1) {
      const away = (dot ? DOT + 2 : 0) + Math.floor(spot / NAME_SPOTS) * NAME_SPOT_STEP;
      const over = y - away - height, beside = y - height / 2;
      const [spotLeft, spotTop] = [
        [x - width / 2, over], [x - height / 2, over], [x + height / 2 - width, over],
        [x + away, beside], [x - away - width, beside], [x - width / 2, y + away],
      ][spot % NAME_SPOTS];
      const left = Math.max(0, Math.min(mapWidth - width, spotLeft)), top = Math.max(0, Math.min(mapHeight - height, spotTop));
      const room = spot < last ? NAME_ROOM_TO_MOVE : NAME_ROOM;
      const clearOf = (box: (typeof taken)[number], by: number) => left >= box.right + by || left + width + by <= box.left || top >= box.bottom + by || top + height + by <= box.top;
      if (!taken.every(box => clearOf(box, room)) || !dots.every((box, other) => !box || clearOf(box, other === index ? 0 : room))) continue;
      taken.push({ left, top, right: left + width, bottom: top + height });
      return { left, top, spot };
    }
    return null;
  });
}

/** How much of a map floating things cover, in pixels: a band over its top, a panel on its right, a sheet at its bottom. */
export interface MapCover {
  top: number;
  right: number;
  bottom: number;
}

/**
 * How far right and down of a map's middle the part its cover leaves clear is centred, in pixels.
 * A cover that leaves nothing clear moves nothing.
 */
export function clearCentre(width: number, height: number, cover: MapCover): { x: number; y: number } {
  return {
    x: cover.right < width ? -cover.right / 2 : 0,
    y: cover.top + cover.bottom < height ? (cover.top - cover.bottom) / 2 : 0,
  };
}
