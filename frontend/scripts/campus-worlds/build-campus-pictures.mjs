/**
 * Draws each school's campus as a flat picture of its 3D world (the card that
 * opens the map, the About page's preview of it), seen from where the map's
 * camera starts: shapes in the world's own colour names (`campusWorldKits.ts`),
 * far lighter than the world, which is too heavy to load for a picture.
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
import { KITS, LINE_METRES } from "../../src/features/events/lib/campusWorldKits.ts";
import { CAMPUS_CARD as CARD, CAMPUS_PICTURE as SIZE } from "../../src/features/events/lib/campusPicture.ts";
import { WORLD_STEP_METRES as STEP } from "../../src/features/events/lib/campusWorldGeometry.ts";

const PIXELS_PER_METRE = 1;
/** A tower taller than this would stand in front of the rest. */
const TALLEST_METRES = 45;
/** Corners closer to a straight line than this are left out, and in the buildings no event is placed at, this much more. */
const TOLERANCE_METRES = 1.4;
const PLAIN_TOLERANCE_METRES = 2.5;
/** Smaller buildings are left out. */
const SMALLEST_SQUARE_METRES = 110;
/** Places a card lights, each with a pin, this far apart. */
const CARD_PLACES = 5;
const CARD_APART_METRES = 75;
const TREE_METRES = 8;
const TREE_HEIGHT_METRES = 4;
/** Buildings are painted in this many rows from back to front, so near ones cover those behind. */
const ROWS = 24;
/** The sun of the day's colours: a wall facing it takes the lighter one, and shadows fall away from it. */
const { sun: SUN } = KITS.golden;
/** How far a building's shadow falls for each metre of its height: an evening's would cover the campus. */
const SHADOW_LENGTH = 0.9;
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

/** The outline around all the points, as a rubber band would lie. */
function hull(points) {
  const sorted = points.toSorted(([ax, ay], [bx, by]) => ax - bx || ay - by);
  const half = (side) => side.reduce((line, point) => {
    while (line.length > 1 && areaOf([line.at(-2), line.at(-1), point]) <= 0) line.pop();
    return [...line, point];
  }, []).slice(0, -1);
  return [...half(sorted), ...half(sorted.toReversed())];
}

/** Lines as one SVG path in whole pixels, each point told by its step from the last: half the letters of their places. */
function pathOf(lines, closed = true) {
  let at = [0, 0];
  return lines.map((line) => {
    const points = line.map((point) => point.map(Math.round)).filter(([x, y], i, all) => i === 0 || x !== all[i - 1][0] || y !== all[i - 1][1]);
    const steps = points.map(([x, y], i) => {
      const [fromX, fromY] = i === 0 ? at : points[i - 1];
      return `${x - fromX} ${y - fromY}`;
    });
    at = points[closed ? 0 : points.length - 1];
    return `m${steps.join(" ").replaceAll(" -", "-")}${closed ? "z" : ""}`;
  }).join("");
}

function buildPicture(world) {
  const { home } = world;
  const cos = Math.cos(home.heading * DEG), sin = Math.sin(home.heading * DEG);
  const depth = Math.cos(home.tilt * DEG), rise = Math.sin(home.tilt * DEG);
  /** World metres as the picture's: right, and down towards the camera. */
  const turned = ([x, z]) => [(x - home.x) * cos + (z - home.z) * sin, (z - home.z) * cos - (x - home.x) * sin];
  const drawn = ([x, y], height = 0) => [SIZE.width / 2 + x * PIXELS_PER_METRE, SIZE.height / 2 + (y * depth - height * rise) * PIXELS_PER_METRE];
  const shows = (points) => {
    const xs = points.map(([x]) => x), ys = points.map(([, y]) => y);
    return Math.max(...xs) > 0 && Math.min(...xs) < SIZE.width && Math.max(...ys) > 0 && Math.min(...ys) < SIZE.height;
  };
  const shapes = [];
  const paint = (fill, rings, place) => { if (rings.length) shapes.push({ fill, ...(place && { place }), d: pathOf(rings) }); };

  for (const [kind, fill] of [["park", "park"], ["pitch", "park"], ["wood", "park"], ["parking", "parking"], ["water", "water"]]) {
    paint(fill, world.a[kind].map(([ring]) => simplifyRing(pointsOf(ring).map(turned), TOLERANCE_METRES * 1.5).map((point) => drawn(point)))
      .filter((ring) => ring.length > 2 && shows(ring)));
  }
  // Roads, without the footpaths: they would fill the picture with hairlines.
  world.r.slice(0, 4).forEach((lines, level) => {
    const shown = lines.map((line) => simplify(pointsOf(line).map(turned), TOLERANCE_METRES * 1.5).map((point) => drawn(point))).filter(shows);
    if (shown.length) shapes.push({ line: Math.round(LINE_METRES[level] * PIXELS_PER_METRE * 10) / 10, d: pathOf(shown, false) });
  });

  const buildings = world.b.map((building) => {
    let ring = simplifyRing(pointsOf(building.o).map(turned), building.id ? TOLERANCE_METRES : PLAIN_TOLERANCE_METRES);
    if (areaOf(ring) < 0) ring = ring.reverse();
    return { ring, place: building.id, name: building.l ?? building.id, height: Math.min(building.h, TALLEST_METRES), nearest: Math.max(...ring.map(([, y]) => y)) };
  }).filter(({ ring, height }) => ring.length > 2 && areaOf(ring) > SMALLEST_SQUARE_METRES && shows([...ring.map((point) => drawn(point)), ...ring.map((point) => drawn(point, height))]))
    .sort((a, b) => a.nearest - b.nearest);

  const sun = [Math.sin((SUN.azimuth - home.heading) * DEG), -Math.cos((SUN.azimuth - home.heading) * DEG)];
  // One shape for every shadow, so none darkens another.
  paint("shadow", buildings.map(({ ring, height }) =>
    hull([...ring, ...ring.map(([x, y]) => [x - sun[0] * height * SHADOW_LENGTH, y - sun[1] * height * SHADOW_LENGTH])].map((point) => drawn(point)))));
  const trees = pointsOf(world.t).map((point) => drawn(turned(point), TREE_HEIGHT_METRES)).filter((point) => shows([point]));
  // A line no longer than its start, which its round ends make a dot.
  if (trees.length) shapes.push({ tree: TREE_METRES * PIXELS_PER_METRE, d: pathOf(trees.map((point) => [point])) });

  const perRow = Math.ceil(buildings.length / ROWS);
  for (let row = 0; row < buildings.length; row += perRow) {
    const plain = { wallA: [], wallB: [], roof: [] };
    const inRow = buildings.slice(row, row + perRow).map((building) => ({ ...building, parts: building.place ? { wallA: [], wallB: [], roof: [] } : plain }));
    for (const { ring, height, parts } of inRow) {
      ring.forEach((from, i) => {
        const to = ring[(i + 1) % ring.length];
        const normal = [to[1] - from[1], from[0] - to[0]];
        // Only the walls that face the camera show.
        if (normal[1] <= 0) return;
        parts[normal[0] * sun[0] + normal[1] * sun[1] > 0 ? "wallA" : "wallB"].push([drawn(from), drawn(to), drawn(to, height), drawn(from, height)]);
      });
      parts.roof.push(ring.map((point) => drawn(point, height)));
    }
    for (const { place, parts } of [{ parts: plain }, ...inRow.filter((building) => building.place)]) {
      for (const [fill, rings] of Object.entries(parts)) paint(fill, rings, place);
    }
  }

  const roofCentre = ({ ring, height }) => drawn([ring.reduce((sum, [x]) => sum + x, 0) / ring.length, ring.reduce((sum, [, y]) => sum + y, 0) / ring.length], height);
  const covers = ({ ring, height }, [x, y]) => [0, height].some((level) => holds(ring.map((point) => drawn(point, level)), [x, y]));
  const named = buildings.filter(({ place }) => place).sort((a, b) => areaOf(b.ring) - areaOf(a.ring));
  // The biggest places well inside the card that nothing stands in front of, not next to each other.
  const card = [];
  for (const building of named) {
    const [x, y] = roofCentre(building);
    const inside = x > CARD.x + CARD.width * 0.08 && x < CARD.x + CARD.width * 0.92 && y > CARD.y + CARD.height * 0.16 && y < CARD.y + CARD.height * 0.86;
    const apart = card.every((other) => Math.hypot(x - roofCentre(other)[0], y - roofCentre(other)[1]) > CARD_APART_METRES * PIXELS_PER_METRE);
    const open = !buildings.slice(buildings.indexOf(building) + 1).some((other) => covers(other, [x, y]));
    if (inside && apart && open && card.length < CARD_PLACES) card.push(building);
  }
  const places = Object.fromEntries(named.map((building) => [building.place, { name: building.name, at: roofCentre(building).map(Math.round) }]));
  return { shapes, places, card: card.map(({ place }) => place) };
}

await mkdir(path.join(assets, "campus-pictures"), { recursive: true });
const schools = args.school ? [args.school] : (await readdir(path.join(assets, "campus-worlds"))).map((file) => path.parse(file).name).sort();
for (const school of schools) {
  const world = JSON.parse(await readFile(path.join(assets, "campus-worlds", `${school}.json`), "utf8"));
  const json = JSON.stringify(buildPicture(world));
  await writeFile(path.join(assets, "campus-pictures", `${school}.json`), json);
  console.log(`${school}: ${(json.length / 1024).toFixed(1)} KB`);
}
