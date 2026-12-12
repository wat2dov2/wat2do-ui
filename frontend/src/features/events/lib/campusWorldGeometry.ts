/**
 * The 3D campus world's coordinates: metres around the campus origin, x east
 * and z south, the way `scripts/campus-worlds/build-campus-world.mjs` writes
 * every world. The build script imports this module too, so the world and the
 * events placed on it share one projection. No imports: Node runs it as is.
 */

/** Every coordinate in a world file is in half metres. */
export const WORLD_STEP_METRES = 0.5;

export type WorldPoint = readonly [x: number, z: number];

/** Metres per degree of longitude and latitude at the origin's latitude. */
function metresPerDegree(originLatitude: number): [number, number] {
  const latitude = originLatitude * Math.PI / 180;
  return [
    111412.84 * Math.cos(latitude) - 93.5 * Math.cos(3 * latitude),
    111132.92 - 559.82 * Math.cos(2 * latitude) + 1.175 * Math.cos(4 * latitude),
  ];
}

/** A latitude and longitude as world metres around `origin` ([latitude, longitude]). */
export function projectToWorld(latitude: number, longitude: number, origin: readonly [number, number]): WorldPoint {
  const [lonMetres, latMetres] = metresPerDegree(origin[0]);
  return [(longitude - origin[1]) * lonMetres, -(latitude - origin[0]) * latMetres];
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
  /** The pan box the camera's target stays inside: [x0, z0, x1, z1] in metres. */
  box: readonly [number, number, number, number];
  minDistance: number;
  maxDistance: number;
  /** Radians from straight down. */
  maxTilt: number;
}

/** Never quite straight down, so the heading stays defined. */
const MIN_TILT = 0.02;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(high, value));

/** The nearest view the limits allow: the target inside the campus box, zoom and tilt within range. Heading is free. */
export function clampView(view: WorldView, limits: WorldViewLimits): WorldView {
  const [x0, z0, x1, z1] = limits.box;
  return {
    x: clamp(view.x, x0, x1),
    z: clamp(view.z, z0, z1),
    distance: clamp(view.distance, limits.minDistance, limits.maxDistance),
    tilt: clamp(view.tilt, MIN_TILT, limits.maxTilt),
    heading: view.heading,
  };
}

const DEG = Math.PI / 180;

/**
 * Where the camera goes to show these places: one up close (closer still on a
 * wide map), several all in view around the middle of their box. Tilt stays
 * between 45 and 60 degrees; heading is kept. Null for no place.
 */
export function viewOfPlaces(points: readonly WorldPoint[], current: Pick<WorldView, "distance" | "tilt">, narrow: boolean): Pick<WorldView, "x" | "z" | "distance" | "tilt"> | null {
  if (points.length === 0) return null;
  const tilt = clamp(current.tilt, 45 * DEG, 60 * DEG);
  if (points.length === 1) {
    const nearest = narrow ? 480 : 300;
    return { x: points[0][0], z: points[0][1], distance: clamp(Math.max(current.distance * 0.6, nearest), nearest, 700), tilt };
  }
  const xs = points.map(point => point[0]), zs = points.map(point => point[1]);
  const [x0, x1, z0, z1] = [Math.min(...xs), Math.max(...xs), Math.min(...zs), Math.max(...zs)];
  return { x: (x0 + x1) / 2, z: (z0 + z1) / 2, distance: clamp(Math.max(x1 - x0, z1 - z0) * 1.6 + 300, 300, 1600), tilt };
}

/** How much of a map floating things cover, in pixels: a band over its top, a panel on its right, a sheet at its bottom. */
export interface MapCover {
  top: number;
  right: number;
  bottom: number;
}

/**
 * The camera view offset (three.js `setViewOffset`) that centres a width x height
 * map's view on the part the cover leaves clear: a frame larger by the difference,
 * cut from the side that moves the centre away from the cover. Null when the cover
 * is even (or none), or leaves nothing clear.
 */
export function clearViewOffset(width: number, height: number, cover: MapCover): { fullWidth: number; fullHeight: number; x: number; y: number } | null {
  const right = cover.right < width ? cover.right : 0;
  // Positive moves the centre down (a band over the top), negative up (a sheet at the bottom).
  const down = cover.top + cover.bottom < height ? cover.top - cover.bottom : 0;
  if (!right && !down) return null;
  return { fullWidth: width + right, fullHeight: height + Math.abs(down), x: right, y: Math.max(0, -down) };
}
