/**
 * Builds a school's 3D campus world (the events page's map view) from
 * OpenStreetMap: building footprints and heights, grass, woods, water,
 * parking, pitches, roads, paths, streams and trees, projected to metres
 * around the campus and rounded to half metres.
 *
 * Reads one Overpass snapshot of the campus box and `<school>.json` beside this
 * script, and writes only `src/features/events/assets/campus-worlds/<school>.json`.
 * The config names every place events can be pinned to by its OpenStreetMap
 * element (`way/123`), with its official name and code, so no building outside
 * that checked list (a neighbour downtown, say) can ever be picked.
 * A place the snapshot no longer has fails the build.
 * The map data is © OpenStreetMap contributors, under the ODbL; the map view
 * credits it.
 *
 *   node scripts/campus-worlds/build-campus-world.mjs --school uwaterloo
 *   node scripts/campus-worlds/build-campus-world.mjs --school uwaterloo --osm saved-overpass.json
 */
import { createHash } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { WORLD_STEP_METRES as STEP, projectToWorld } from "../../src/features/events/lib/campusWorldGeometry.ts";

const OVERPASS_URL = "https://overpass-api.de/api/interpreter";
/** Footprints are kept this far past the campus's box, over which the campus gives way to the map around it. */
const MARGIN_METRES = 450;
/** Building outlines are simplified to this tolerance, in metres. */
const BUILDING_TOLERANCE = 0.45;
/** Building kinds: university, residence, house, commercial, small. */
const KIND = {
  university: 0, college: 0, school: 0, public: 0, civic: 0, sports_centre: 0,
  dormitory: 1, apartments: 1, residential: 1,
  house: 2, detached: 2, semidetached_house: 2, terrace: 2,
  commercial: 3, retail: 3, office: 3, industrial: 3, supermarket: 3,
  garage: 4, garages: 4, shed: 4, roof: 4, service: 4, carport: 4, hut: 4,
};
const DEFAULT_HEIGHT = { 0: 13, 1: 12, 2: 7, 3: 8, 4: 3.5 };
/** Line classes: 0-4 roads (major to footpath), 5 waterways. */
const ROAD_CLASS = {
  secondary: 0, secondary_link: 0, tertiary: 1, tertiary_link: 1,
  residential: 2, unclassified: 2, living_street: 2,
  service: 3, track: 3,
  footway: 4, path: 4, cycleway: 4, pedestrian: 4, steps: 4,
};
const AREA_CLASSES = {
  water: tags => tags.natural === "water" || Boolean(tags.water) || ["reservoir", "basin"].includes(tags.landuse),
  wood: tags => ["wood", "scrub"].includes(tags.natural) || tags.landuse === "forest" || tags.leisure === "nature_reserve",
  pitch: tags => ["pitch", "track"].includes(tags.leisure),
  park: tags => ["park", "garden", "golf_course"].includes(tags.leisure) || ["grass", "recreation_ground", "meadow", "village_green"].includes(tags.landuse) || tags.natural === "grassland",
  parking: tags => tags.amenity === "parking" && !["underground", "multi-storey"].includes(tags.parking),
};

const scriptDir = path.dirname(fileURLToPath(import.meta.url));
const { values: args } = parseArgs({ options: { school: { type: "string", default: "uwaterloo" }, osm: { type: "string" } } });
const school = args.school;
const config = JSON.parse(await readFile(path.join(scriptDir, `${school}.json`), "utf8"));
const outputPath = path.join(scriptDir, "../../src/features/events/assets/campus-worlds", `${school}.json`);

function overpassQuery([south, west, north, east]) {
  const box = `(${south},${west},${north},${east})`;
  return `[out:json][timeout:90];(${[
    'way["building"]', 'relation["building"]', 'way["highway"]',
    'way["amenity"="parking"]', 'relation["amenity"="parking"]',
    'way["landuse"~"grass|recreation_ground|meadow|forest|village_green"]',
    'way["leisure"~"park|pitch|garden|track|golf_course|nature_reserve"]',
    'way["natural"~"water|wood|scrub|grassland"]', 'relation["natural"="water"]',
    'way["waterway"]', 'node["natural"="tree"]',
  ].map(selector => selector + box + ";").join("")});out body;>;out skel qt;`;
}

async function readSnapshot() {
  if (args.osm) return JSON.parse(await readFile(args.osm, "utf8"));
  const response = await fetch(OVERPASS_URL, {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "wat2do-campus-world/1.0" },
    body: new URLSearchParams({ data: overpassQuery(config.bbox) }),
  });
  if (!response.ok) throw new Error(`Overpass answered ${response.status}`);
  return response.json();
}

const project = (lat, lon) => projectToWorld(lat, lon, config.origin);
const half = value => Math.round(value / STEP);
const [boxX0, boxZ0, boxX1, boxZ1] = config.pan_box;
const inBox = (x, z, margin = MARGIN_METRES) => boxX0 - margin <= x && x <= boxX1 + margin && boxZ0 - margin <= z && z <= boxZ1 + margin;

/** Douglas-Peucker on [x, z] points. */
function simplify(points, tolerance) {
  if (points.length < 3) return points;
  const keep = points.map(() => false);
  keep[0] = keep[points.length - 1] = true;
  const stack = [[0, points.length - 1]];
  while (stack.length) {
    const [a, b] = stack.pop();
    const [ax, az] = points[a];
    const [bx, bz] = points[b];
    const dx = bx - ax, dz = bz - az;
    const length = Math.hypot(dx, dz);
    let best = -1, bestIndex = -1;
    for (let i = a + 1; i < b; i++) {
      const [px, pz] = points[i];
      const distance = length > 1e-6 ? Math.abs(dx * (az - pz) - dz * (ax - px)) / length : Math.hypot(px - ax, pz - az);
      if (distance > best) { best = distance; bestIndex = i; }
    }
    if (best > tolerance) {
      keep[bestIndex] = true;
      stack.push([a, bestIndex], [bestIndex, b]);
    }
  }
  return points.filter((_, i) => keep[i]);
}

const signedArea = ring => ring.reduce((sum, [x1, z1], i) => {
  const [x2, z2] = ring[(i + 1) % ring.length];
  return sum + x1 * z2 - x2 * z1;
}, 0) / 2;

/**
 * A ring (metres) cut to the world's box plus its margin, so a lake or a
 * coastline kilometres long keeps only the part the camera can see.
 */
function clipToBox(points) {
  const edges = [
    [point => point[0] >= boxX0 - MARGIN_METRES, (a, b) => crossAt(a, b, 0, boxX0 - MARGIN_METRES)],
    [point => point[0] <= boxX1 + MARGIN_METRES, (a, b) => crossAt(a, b, 0, boxX1 + MARGIN_METRES)],
    [point => point[1] >= boxZ0 - MARGIN_METRES, (a, b) => crossAt(a, b, 1, boxZ0 - MARGIN_METRES)],
    [point => point[1] <= boxZ1 + MARGIN_METRES, (a, b) => crossAt(a, b, 1, boxZ1 + MARGIN_METRES)],
  ];
  let ring = points;
  for (const [inside, cross] of edges) {
    const next = [];
    ring.forEach((point, i) => {
      const previous = ring[(i + ring.length - 1) % ring.length];
      if (inside(point)) {
        if (!inside(previous)) next.push(cross(previous, point));
        next.push(point);
      } else if (inside(previous)) next.push(cross(previous, point));
    });
    ring = next;
    if (!ring.length) break;
  }
  return ring;
}

/** Where the segment a-b crosses the line where coordinate `axis` equals `value`. */
function crossAt(a, b, axis, value) {
  const t = (value - a[axis]) / (b[axis] - a[axis]);
  return [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t];
}

/** A closed ring simplified, in half metres, or null when too small to draw. */
function cleanRing(points, tolerance) {
  let ring = points;
  if (ring.length > 1 && ring[0][0] === ring.at(-1)[0] && ring[0][1] === ring.at(-1)[1]) ring = ring.slice(0, -1);
  if (ring.length < 3) return null;
  // Simplify as two open halves split at the point farthest from the first.
  let far = 0, farDistance = -1;
  ring.forEach(([x, z], i) => {
    const distance = (x - ring[0][0]) ** 2 + (z - ring[0][1]) ** 2;
    if (distance > farDistance) { farDistance = distance; far = i; }
  });
  const simplified = [...simplify(ring.slice(0, far + 1), tolerance).slice(0, -1), ...simplify([...ring.slice(far), ring[0]], tolerance).slice(0, -1)];
  const quantized = [];
  for (const [x, z] of simplified) {
    const point = [half(x), half(z)];
    const last = quantized.at(-1);
    if (!last || last[0] !== point[0] || last[1] !== point[1]) quantized.push(point);
  }
  if (quantized.length > 1 && quantized[0][0] === quantized.at(-1)[0] && quantized[0][1] === quantized.at(-1)[1]) quantized.pop();
  if (quantized.length < 3) return null;
  // Under 2 m² (half-metre units square to quarter square metres).
  if (Math.abs(signedArea(quantized)) < 8) return null;
  return quantized;
}

const flat = ring => ring.flat();
const number = value => {
  const match = /^\s*([0-9]+(?:\.[0-9]+)?)/.exec(String(value ?? ""));
  return match ? Number(match[1]) : null;
};
const round1 = value => Math.round(value * 10) / 10;

const snapshot = await readSnapshot();
const nodes = new Map();
const ways = new Map();
const relations = [];
for (const element of snapshot.elements) {
  if (element.type === "node") nodes.set(element.id, element);
  else if (element.type === "way") {
    if (ways.has(element.id) && !element.tags) continue;
    ways.set(element.id, element);
  } else relations.push(element);
}
const wayPoints = way => way.nodes.flatMap(id => nodes.has(id) ? [project(nodes.get(id).lat, nodes.get(id).lon)] : []);
const samePoint = (a, b) => a[0] === b[0] && a[1] === b[1];

/** Join a relation's member ways into closed rings. */
function joinRings(wayIds) {
  const segments = wayIds.flatMap(id => ways.has(id) ? [wayPoints(ways.get(id))] : []).filter(segment => segment.length >= 2);
  const rings = [];
  while (segments.length) {
    let ring = segments.shift();
    let changed = true;
    while (!samePoint(ring[0], ring.at(-1)) && changed) {
      changed = false;
      for (let i = 0; i < segments.length; i++) {
        const segment = segments[i];
        if (samePoint(segment[0], ring.at(-1))) ring = [...ring, ...segment.slice(1)];
        else if (samePoint(segment.at(-1), ring.at(-1))) ring = [...ring, ...segment.toReversed().slice(1)];
        else if (samePoint(segment.at(-1), ring[0])) ring = [...segment.slice(0, -1), ...ring];
        else if (samePoint(segment[0], ring[0])) ring = [...segment.toReversed().slice(0, -1), ...ring];
        else continue;
        segments.splice(i, 1);
        changed = true;
        break;
      }
    }
    if (samePoint(ring[0], ring.at(-1))) rings.push(ring);
  }
  return rings;
}

/** The campus places, by OpenStreetMap element. */
const places = new Map(config.places.map(place => [place.osm, place]));
const usedPlaces = new Set();

const buildings = [];

function addBuilding(tags, outerRings, innerRings, osmId, osmType) {
  const type = tags.building ?? "yes";
  let kind = KIND[type] ?? (tags.name && tags.ref ? 0 : type === "yes" ? 2 : 3);
  if (type === "yes" && !tags.ref) kind = tags.name ? 3 : 2;
  let height = number(tags.height);
  const levels = number(tags["building:levels"]);
  if (height === null && levels !== null) height = levels * (kind === 0 ? 3.9 : 3) + (kind === 2 ? 2.5 : 1.5);
  height ??= DEFAULT_HEIGHT[kind];
  let minHeight = number(tags.min_height);
  if (minHeight === null && number(tags["building:min_level"]) !== null) minHeight = number(tags["building:min_level"]) * 3.5;
  const place = places.get(`${osmType}/${osmId}`);
  height = place?.height ?? height;
  if (type === "roof") {
    minHeight ||= Math.max(height - 1.2, 2.5);
    height = Math.max(height, minHeight + 1);
  }
  const outers = outerRings.map(ring => cleanRing(ring, BUILDING_TOLERANCE)).filter(Boolean);
  if (!outers.length) return;
  const holes = innerRings.map(ring => cleanRing(ring, BUILDING_TOLERANCE)).filter(Boolean);
  const centreX = outers[0].reduce((sum, point) => sum + point[0], 0) / outers[0].length * STEP;
  const centreZ = outers[0].reduce((sum, point) => sum + point[1], 0) / outers[0].length * STEP;
  if (!inBox(centreX, centreZ)) return;
  const seed = parseInt(createHash("md5").update(String(osmId)).digest("hex").slice(0, 4), 16) % 997;
  const building = { o: flat(outers[0]), h: round1(height), k: kind, s: seed };
  // A footprint's other outer rings become their own buildings with the same look.
  for (const extra of outers.slice(1)) buildings.push({ o: flat(extra), h: round1(height), k: kind, s: seed });
  if (holes.length) building.i = holes.map(flat);
  if (minHeight) building.m = round1(minHeight);
  if (place) {
    building.n = place.name;
    building.id = place.id;
    if (place.label) building.l = place.label;
    usedPlaces.add(place.osm);
  } else if (tags.name) building.n = tags.name;
  buildings.push(building);
}

// Multipolygon buildings first, then plain ways that are not their members.
const relationWays = new Set();
for (const relation of relations) {
  const tags = relation.tags ?? {};
  if (tags.type !== "multipolygon") continue;
  const outer = relation.members.filter(member => member.type === "way" && ["outer", ""].includes(member.role)).map(member => member.ref);
  const inner = relation.members.filter(member => member.type === "way" && member.role === "inner").map(member => member.ref);
  if ("building" in tags) {
    // A complex whose member buildings are places themselves (four halls joined as one
    // learning centre) is drawn as those buildings, each with its own name.
    const memberPlaces = outer.filter(id => places.has(`way/${id}`));
    if (memberPlaces.length && places.has(`relation/${relation.id}`)) {
      throw new Error(`relation/${relation.id} and its member ways ${memberPlaces.join(", ")} are all places: list one or the other`);
    }
    if (memberPlaces.length) continue;
    addBuilding(tags, joinRings(outer), joinRings(inner), relation.id, "relation");
    outer.forEach(id => relationWays.add(id));
  } else if (tags.natural === "water" || tags.amenity === "parking" || tags.leisure || tags.landuse) {
    relation.outerRings = joinRings(outer);
    relation.innerRings = joinRings(inner);
  }
}
for (const way of ways.values()) {
  const tags = way.tags;
  if (!tags || !("building" in tags) || relationWays.has(way.id)) continue;
  if (["no", "construction"].includes(tags.building) && !tags.name) continue;
  // A negative layer means underground, unless the mapper says the building stands on the surface (York Lanes).
  if (tags.location === "underground" || (String(tags.layer ?? "").startsWith("-") && tags.location !== "surface")) continue;
  const points = wayPoints(way);
  if (points.length < 4 || !samePoint(points[0], points.at(-1))) continue;
  addBuilding(tags, [points], [], way.id, "way");
}

const areas = Object.fromEntries(Object.keys(AREA_CLASSES).map(name => [name, []]));
function addArea(tags, outers, inners) {
  const areaClass = Object.keys(AREA_CLASSES).find(name => AREA_CLASSES[name](tags));
  if (!areaClass) return;
  const tolerance = areaClass === "parking" || areaClass === "pitch" ? 1 : 1.6;
  for (const ring of outers) {
    const clean = cleanRing(clipToBox(ring), tolerance);
    if (!clean) continue;
    areas[areaClass].push([flat(clean), ...inners.map(inner => cleanRing(clipToBox(inner), tolerance)).filter(Boolean).map(flat)]);
  }
}
for (const relation of relations) if (relation.outerRings) addArea(relation.tags, relation.outerRings, relation.innerRings);
for (const way of ways.values()) {
  const tags = way.tags;
  if (!tags || "building" in tags || "highway" in tags) continue;
  const points = wayPoints(way);
  if (points.length >= 4 && samePoint(points[0], points.at(-1))) addArea(tags, [points], []);
}

const lines = [[], [], [], [], [], []];
for (const way of ways.values()) {
  const tags = way.tags;
  if (!tags) continue;
  let lineClass = null;
  if ("highway" in tags) {
    lineClass = ROAD_CLASS[tags.highway] ?? null;
    const underground = ["yes", "building_passage"].includes(tags.tunnel) || tags.indoor === "yes" || String(tags.level ?? "").startsWith("-") || String(tags.layer ?? "").startsWith("-") || tags.area === "yes";
    if (underground) lineClass = null;
  } else if (["stream", "river", "canal", "drain", "ditch"].includes(tags.waterway)) {
    lineClass = tags.tunnel === "culvert" ? null : 5;
  }
  if (lineClass === null) continue;
  const points = wayPoints(way);
  if (!points.some(([x, z]) => inBox(x, z))) continue;
  const line = [];
  for (const [x, z] of simplify(points, lineClass >= 4 ? 0.8 : 1.2)) {
    const a = half(x), b = half(z);
    if (line.length >= 2 && line.at(-2) === a && line.at(-1) === b) continue;
    line.push(a, b);
  }
  if (line.length >= 4) lines[lineClass].push(line);
}

const trees = [];
for (const node of nodes.values()) {
  if (node.tags?.natural !== "tree") continue;
  const [x, z] = project(node.lat, node.lon);
  if (inBox(x, z)) trees.push(half(x), half(z));
}

// Places that are not buildings, such as a lake, sit at the centre of their outline.
const points = config.points.flatMap(place => {
  const relation = relations.find(candidate => candidate.tags?.name === place.relation_name && candidate.outerRings?.length);
  if (!relation) return [];
  const ring = relation.outerRings[0];
  const x = ring.reduce((sum, point) => sum + point[0], 0) / ring.length;
  const z = ring.reduce((sum, point) => sum + point[1], 0) / ring.length;
  return [{ id: place.id, n: place.name, x: half(x), z: half(z), h: place.height }];
});

const missing = [
  ...config.places.filter(place => !usedPlaces.has(place.osm)).map(place => `${place.id} (${place.osm})`),
  ...config.points.filter(place => !points.some(point => point.id === place.id)).map(place => `${place.id} (${place.relation_name})`),
];
if (missing.length) throw new Error(`Places not in the OpenStreetMap snapshot, or outside the box: ${missing.join(", ")}`);

const world = {
  snapshot: snapshot.osm3s.timestamp_osm_base.slice(0, 10),
  origin: config.origin,
  box: config.pan_box,
  home: config.home,
  b: buildings,
  p: points,
  a: areas,
  r: lines,
  t: trees,
};
const json = JSON.stringify(world);
await writeFile(outputPath, json);
console.log(`${school}: ${buildings.length} buildings (${usedPlaces.size} places), ${points.length} other places, ${trees.length / 2} trees, ${(json.length / 1024).toFixed(0)} KB`);
