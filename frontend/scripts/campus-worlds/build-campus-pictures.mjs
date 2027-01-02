/**
 * Draws each school's campus as a small flat picture of its 3D world (the card
 * that opens the map), seen from where the map's camera starts: a few shapes
 * in the world's own colour names (`campusWorldKits.ts`), far lighter than the
 * world, which is too heavy to load for a picture.
 *
 * Reads `src/features/events/assets/campus-worlds/<school>.json` and writes
 * `src/features/events/assets/campus-pictures/<school>.json`. Run it after
 * `build-campus-world.mjs`:
 *
 *   node scripts/campus-worlds/build-campus-pictures.mjs --school uwaterloo
 *   node scripts/campus-worlds/build-campus-pictures.mjs
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { LINE_METRES } from "../../src/features/events/lib/campusWorldKits.ts";
import { CAMPUS_PICTURE as SIZE } from "../../src/features/events/lib/campusPicture.ts";
import { WORLD_STEP_METRES as STEP } from "../../src/features/events/lib/campusWorldGeometry.ts";

/** How much of the campus shows from side to side. */
const WIDTH_METRES = 560;
/** A tower taller than this would stand in front of the rest. */
const TALLEST_METRES = 45;
/** Corners closer to a straight line than this are left out. */
const TOLERANCE_METRES = 1.4;
/** Smaller buildings are left out. */
const SMALLEST_SQUARE_METRES = 90;
/** Places lit as if something is on there, each with a pin, this far apart. */
const LIT_PLACES = 5;
const LIT_APART_METRES = 75;
/** Buildings are painted in this many rows from back to front, so near ones cover those behind. */
const ROWS = 14;
/** The sun of the day's colours: a wall facing it takes the lighter one. */
const SUN_AZIMUTH = 100;
const DEG = Math.PI / 180;

const assets = path.join(path.dirname(fileURLToPath(import.meta.url)), "../../src/features/events/assets");
const { values: args } = parseArgs({ options: { school: { type: "string" } } });

const pointsOf = (flat) => Array.from({ length: flat.length / 2 }, (_, i) => [flat[2 * i] * STEP, flat[2 * i + 1] * STEP]);
const areaOf = (ring) => ring.reduce((sum, [x, y], i) => {
  const [nextX, nextY] = ring[(i + 1) % ring.length];
  return sum + x * nextY - nextX * y;
}, 0) / 2;

/** Whether a point lies in a ring. */
function holds(ring, [x, y]) {
  return ring.reduce((inside, [ax, ay], i) => {
    const [bx, by] = ring[(i + 1) % ring.length];
    return ay > y !== by > y && x < ax + ((y - ay) / (by - ay)) * (bx - ax) ? !inside : inside;
  }, false);
}

/** Ramer-Douglas-Peucker. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const [ax, ay] = points[0], [bx, by] = points.at(-1);
  const length = Math.hypot(bx - ax, by - ay);
  let farthest = 0, at = 0;
  for (let i = 1; i < points.length - 1; i++) {
    const [x, y] = points[i];
    const away = length === 0 ? Math.hypot(x - ax, y - ay) : Math.abs((bx - ax) * (ay - y) - (ax - x) * (by - ay)) / length;
    if (away > farthest) [farthest, at] = [away, i];
  }
  if (farthest <= tolerance) return [points[0], points.at(-1)];
  return [...simplify(points.slice(0, at + 1), tolerance).slice(0, -1), ...simplify(points.slice(at), tolerance)];
}

/** A closed outline, cut where it is farthest from its start so both halves can be simplified. */
function simplifyRing(ring, tolerance) {
  let at = 0;
  ring.forEach(([x, y], i) => {
    if (Math.hypot(x - ring[0][0], y - ring[0][1]) > Math.hypot(ring[at][0] - ring[0][0], ring[at][1] - ring[0][1])) at = i;
  });
  return [...simplify(ring.slice(0, at + 1), tolerance).slice(0, -1), ...simplify([...ring.slice(at), ring[0]], tolerance).slice(0, -1)];
}

function buildPicture(world) {
  const { home } = world;
  const scale = SIZE.width / WIDTH_METRES;
  const cos = Math.cos(home.heading * DEG), sin = Math.sin(home.heading * DEG);
  const depth = Math.cos(home.tilt * DEG), rise = Math.sin(home.tilt * DEG);
  /** World metres as the picture's: right, and down towards the camera. */
  const turned = ([x, z]) => [(x - home.x) * cos + (z - home.z) * sin, (z - home.z) * cos - (x - home.x) * sin];
  const drawn = ([x, y], height = 0) => [SIZE.width / 2 + x * scale, SIZE.height * 0.56 + (y * depth - height * rise) * scale];
  const write = (points) => points.map(([x, y]) => `${Math.round(x)} ${Math.round(y)}`).join("L");
  const outline = (points) => `M${write(points)}Z`;
  const shows = (points) => {
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    return Math.max(...xs) > 0 && Math.min(...xs) < SIZE.width && Math.max(...ys) > 0 && Math.min(...ys) < SIZE.height;
  };
  const shapes = [];
  const paint = (fill, paths) => { if (paths.length) shapes.push({ fill, d: paths.join("") }); };

  for (const [kind, fill] of [["park", "park"], ["pitch", "park"], ["wood", "park"], ["parking", "parking"], ["water", "water"]]) {
    paint(fill, world.a[kind].map(([ring]) => simplifyRing(pointsOf(ring).map(turned), TOLERANCE_METRES * 1.5).map((point) => drawn(point)))
      .filter((ring) => ring.length > 2 && shows(ring)).map(outline));
  }
  // Roads, without the footpaths: they would fill the picture with hairlines.
  world.r.slice(0, 4).forEach((lines, level) => {
    const paths = lines.map((line) => simplify(pointsOf(line).map(turned), TOLERANCE_METRES * 1.5).map((point) => drawn(point)))
      .filter(shows).map((line) => `M${write(line)}`);
    if (paths.length) shapes.push({ line: Math.round(LINE_METRES[level] * scale * 10) / 10, d: paths.join("") });
  });

  const buildings = world.b.map((building) => {
    let ring = simplifyRing(pointsOf(building.o).map(turned), TOLERANCE_METRES);
    if (areaOf(ring) < 0) ring = ring.reverse();
    return { ring, place: building.id, height: Math.min(building.h, TALLEST_METRES), nearest: Math.max(...ring.map(([, y]) => y)) };
  }).filter(({ ring, height }) => ring.length > 2 && areaOf(ring) > SMALLEST_SQUARE_METRES && shows([...ring.map((point) => drawn(point)), ...ring.map((point) => drawn(point, height))]))
    .sort((a, b) => a.nearest - b.nearest);

  const roofCentre = ({ ring, height }) => drawn([ring.reduce((sum, [x]) => sum + x, 0) / ring.length, ring.reduce((sum, [, y]) => sum + y, 0) / ring.length], height);
  const covers = ({ ring, height }, [x, y]) => [0, height].some((level) => holds(ring.map((point) => drawn(point, level)), [x, y]));
  // The biggest places well inside the picture that nothing stands in front of, not next to each other.
  const lit = [];
  for (const building of buildings.filter(({ place }) => place).sort((a, b) => areaOf(b.ring) - areaOf(a.ring))) {
    const [x, y] = roofCentre(building);
    const inside = x > SIZE.width * 0.08 && x < SIZE.width * 0.92 && y > SIZE.height * 0.16 && y < SIZE.height * 0.86;
    const apart = lit.every((other) => Math.hypot(x - roofCentre(other)[0], y - roofCentre(other)[1]) > LIT_APART_METRES * scale);
    const open = !buildings.slice(buildings.indexOf(building) + 1).some((other) => covers(other, [x, y]));
    if (inside && apart && open && lit.length < LIT_PLACES) lit.push(building);
  }

  const sun = [Math.sin((SUN_AZIMUTH - home.heading) * DEG), -Math.cos((SUN_AZIMUTH - home.heading) * DEG)];
  const perRow = Math.ceil(buildings.length / ROWS);
  for (let row = 0; row < buildings.length; row += perRow) {
    const parts = { wallA: [], wallB: [], roof: [], litWallA: [], litWallB: [], litRoof: [] };
    for (const building of buildings.slice(row, row + perRow)) {
      const { ring, height } = building;
      const part = lit.includes(building) ? (name) => parts[`lit${name[0].toUpperCase()}${name.slice(1)}`] : (name) => parts[name];
      ring.forEach((from, i) => {
        const to = ring[(i + 1) % ring.length];
        const normal = [to[1] - from[1], from[0] - to[0]];
        // Only the walls that face the camera show.
        if (normal[1] <= 0) return;
        part(normal[0] * sun[0] + normal[1] * sun[1] > 0 ? "wallA" : "wallB").push(outline([drawn(from), drawn(to), drawn(to, height), drawn(from, height)]));
      });
      part("roof").push(outline(ring.map((point) => drawn(point, height))));
    }
    for (const [fill, paths] of Object.entries(parts)) paint(fill, paths);
  }
  return { shapes, pins: lit.map((building) => roofCentre(building).map(Math.round)) };
}

await mkdir(path.join(assets, "campus-pictures"), { recursive: true });
const schools = args.school ? [args.school] : (await readdir(path.join(assets, "campus-worlds"))).map((file) => path.parse(file).name).sort();
for (const school of schools) {
  const world = JSON.parse(await readFile(path.join(assets, "campus-worlds", `${school}.json`), "utf8"));
  const json = JSON.stringify(buildPicture(world));
  await writeFile(path.join(assets, "campus-pictures", `${school}.json`), json);
  console.log(`${school}: ${(json.length / 1024).toFixed(1)} KB`);
}
