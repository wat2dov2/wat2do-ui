import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import type { Event } from "../src/shared/types";
import { filterEvents } from "../src/features/search/api/searchService";
import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "../src/features/search/api/filterService";
import { campusPlaces, matchPlaceByText, placeAtPoint, placeEvents, type CampusPlaceAlias, type CampusWorldAsset } from "../src/features/events/lib/campusWorld";
import { clampView, clearViewOffset, projectToWorld, type MapCover, type WorldViewLimits } from "../src/features/events/lib/campusWorldGeometry";
import { aliases as uwaterlooAliases } from "../src/features/events/lib/campusWorlds/uwaterloo";
import { hasCampusWorld } from "../src/features/events/lib/campusWorlds";

const ORIGIN: [number, number] = [43.47275, -80.5495];
/** A 20 m square in half metres, centred on (x, z) metres. */
const square = (x: number, z: number) => [-10, -10, 10, -10, 10, 10, -10, 10].map((offset, i) => ((i % 2 ? z : x) + offset) * 2);
const WORLD: CampusWorldAsset = {
  snapshot: "2026-12-07", origin: ORIGIN, box: [-500, -400, 500, 400], home: { x: 0, z: 0, distance: 1500, tilt: 52, heading: 18 },
  b: [
    { o: square(0, 0), h: 20, k: 0, s: 1, n: "Davis Centre (DC)", id: "DC", l: "DC" },
    { o: square(100, 0), h: 22, k: 0, s: 2, n: "Mathematics & Computer (MC)", id: "MC", l: "MC" },
    { o: square(0, 100), h: 15, k: 0, s: 3, n: "Student Life Centre (SLC)", id: "SLC" },
    { o: square(300, 300), h: 7, k: 2, s: 4 },
  ],
  p: [{ id: "LAKE", n: "Columbia Lake", x: -600, z: 0, h: 2 }],
  a: { water: [], wood: [], pitch: [], park: [], parking: [] },
  r: [[], [], [], [], [], []],
  t: [],
};
const ALIASES: CampusPlaceAlias[] = [["Davis Centre", "DC"], ["Bomber", "SLC"], ["Student Life Centre", "SLC"], ["Columbia Lake", "LAKE"], ["Gone Hall", "GONE"]];
const DAY_MS = 864e5;
const upcoming = [{ dtstart_utc: new Date(Date.now() + DAY_MS).toISOString(), dtend_utc: new Date(Date.now() + DAY_MS + 36e5).toISOString() }];

/** [longitude, latitude] of a world point, for an event the feed geocoded there. */
function coordinatesAt(x: number, z: number): [number, number] {
  const [east] = projectToWorld(ORIGIN[0], ORIGIN[1] + 0.01, ORIGIN);
  const [, south] = projectToWorld(ORIGIN[0] + 0.01, ORIGIN[1], ORIGIN);
  return [ORIGIN[1] + x / east * 0.01, ORIGIN[0] + z / south * 0.01];
}

function event(id: number, location: string | null, extra: Partial<Event> = {}): Event {
  return { id, title: `Event ${id}`, school: "uwaterloo", location, occurrences: upcoming, food: [], price: 0, ...extra } as unknown as Event;
}

test("a location names its building by code (as its own word, in capitals) or by any spelling of its name", () => {
  const known: CampusPlaceAlias[] = [...ALIASES, ["DC", "DC"], ["MC", "MC"], ["SLC", "SLC"]];
  expect(matchPlaceByText("DC 1351", known)).toBe("DC");
  expect(matchPlaceByText("MC-4020", known)).toBe("MC");
  expect(matchPlaceByText("davis centre, room 1302", known)).toBe("DC");
  expect(matchPlaceByText("The Bomber (SLC)", known)).toBe("SLC");
  // A code inside a word, or in lower case, is not the building.
  expect(matchPlaceByText("DCX Lounge", known)).toBeNull();
  expect(matchPlaceByText("ADC room", known)).toBeNull();
  expect(matchPlaceByText("dc library", known)).toBeNull();
  // The place named first wins: "MC" comes before "DC".
  expect(matchPlaceByText("MC 2017, then DC", known)).toBe("MC");
  expect(matchPlaceByText("Online", known)).toBeNull();
});

test("a geocoded point joins the building it falls in, else the nearest one within the snap distance", () => {
  const places = campusPlaces(WORLD);
  expect([...places.keys()]).toEqual(["DC", "MC", "SLC", "LAKE"]);
  expect(places.get("MC")).toMatchObject({ name: "Mathematics & Computer (MC)", title: "Mathematics & Computer", short: "MC", x: 100, z: 0, top: 22, building: 1 });
  expect(places.get("LAKE")).toMatchObject({ x: -300, z: 0, building: -1 });
  expect(placeAtPoint([2, 3], places.values(), 30)).toBe("DC");
  expect(placeAtPoint([125, 0], places.values(), 30)).toBe("MC");
  expect(placeAtPoint([200, 0], places.values(), 30)).toBeNull();
  // Unnamed buildings are never places.
  expect(placeAtPoint([300, 300], places.values(), 30)).toBeNull();
});

test("each filtered event is counted at its building, and the rest are left off the map", () => {
  const events = [
    event(1, "DC 1351", { free_food_on_campus: true }),
    event(2, "Davis Centre", { free_food_on_campus: true }),
    event(3, "The Bomber", { free_food_on_campus: true }),
    event(4, "MC 4020"),
    event(5, "Zoom", { free_food_on_campus: true }),
    event(6, "Room 101", { free_food_on_campus: true, map_coordinates: coordinatesAt(100, 5) } as Partial<Event>),
    event(7, "Columbia Lake fields", { free_food_on_campus: true }),
    event(8, "Gone Hall", { free_food_on_campus: true }),
  ];
  const places = campusPlaces(WORLD);
  const all = placeEvents(events, WORLD, places, ALIASES, 30);
  // Zoom names no place, and an alias of a place the world does not have never pins anything: 5 and 8 stay off the map.
  expect(Object.fromEntries([...all].map(([id, placed]) => [id, placed.map(item => item.id)]))).toEqual({ DC: [1, 2], SLC: [3], MC: [4, 6], LAKE: [7] });

  // The map gets the list the filter bar already filtered: free food leaves MC 4020 out.
  const freeFood = filterEvents(events, {
    ...filterStateToStoreValues({ ...EMPTY_FILTER_STATE, freeFoodOnCampus: true }), startFrom: "", goingEventIds: [], campusSeasonOptions: [],
  }, () => "America/Toronto");
  const filtered = placeEvents(freeFood, WORLD, places, ALIASES, 30);
  expect(Object.fromEntries([...filtered].map(([id, placed]) => [id, placed.length]))).toEqual({ DC: 2, SLC: 1, MC: 1, LAKE: 1 });
});

test("the camera stays over the campus, within its zoom and tilt, whatever it is asked", () => {
  const limits: WorldViewLimits = { box: [-1658, -1305, 1658, 1306], minDistance: 90, maxDistance: 3200, maxTilt: 70 * Math.PI / 180 };
  expect(clampView({ x: 5000, z: -5000, distance: 10, tilt: 2, heading: 7 }, limits)).toEqual({ x: 1658, z: -1305, distance: 90, tilt: limits.maxTilt, heading: 7 });
  expect(clampView({ x: -2000, z: 2000, distance: 99999, tilt: -1, heading: -1 }, limits)).toEqual({ x: -1658, z: 1306, distance: 3200, tilt: 0.02, heading: -1 });
  const inside = { x: 12, z: -40, distance: 800, tilt: 0.9, heading: 0.3 };
  expect(clampView(inside, limits)).toEqual(inside);
});

test("the camera centres on the part of the map the filter bar, the place card and the sheet leave clear", () => {
  // Where the camera's target lands on a 1000 x 600 map.
  const centre = (cover: MapCover) => {
    const offset = clearViewOffset(1000, 600, cover);
    return offset ? [offset.fullWidth / 2 - offset.x, offset.fullHeight / 2 - offset.y] : [500, 300];
  };
  expect(clearViewOffset(1000, 600, { top: 0, right: 0, bottom: 0 })).toBeNull();
  // Below the filter bar's 56 px band.
  expect(centre({ top: 56, right: 0, bottom: 0 })).toEqual([500, 328]);
  // Left of a 360 px card, below the band.
  expect(centre({ top: 56, right: 360, bottom: 0 })).toEqual([320, 328]);
  // Between the band and a 170 px sheet.
  expect(centre({ top: 56, right: 0, bottom: 170 })).toEqual([500, 243]);
  // A sheet open over everything below the band leaves nothing to centre on, so the view stays put.
  expect(centre({ top: 56, right: 0, bottom: 560 })).toEqual([500, 300]);
});

test("every uwaterloo alias names a place its committed world has", () => {
  expect(hasCampusWorld("uwaterloo")).toBe(true);
  expect(hasCampusWorld("utsg")).toBe(false);
  const world = JSON.parse(readFileSync(new URL("../src/features/events/assets/campus-worlds/uwaterloo.json", import.meta.url), "utf8")) as CampusWorldAsset;
  const places = campusPlaces(world);
  expect(uwaterlooAliases.filter(([, id]) => !places.has(id))).toEqual([]);
  // Real locations clubs wrote land on the right buildings.
  const placed = placeEvents([
    event(1, "E7 2nd floor"), event(2, "PSE"), event(3, "SLC Great Hall"), event(4, "Dana Porter Library"),
    event(5, "Grad House"), event(6, "QNC 1501"), event(7, "Online (Discord)"),
  ], world, places, uwaterlooAliases, 30);
  // "Online (Discord)" stays off the map.
  expect(Object.fromEntries([...placed].map(([id, items]) => [id, items.map(item => item.id)]))).toEqual({ E7: [1, 2], SLC: [3], LIB: [4], GH: [5], QNC: [6] });
  // Every place stands inside the pan box, so the camera can reach it.
  const [x0, z0, x1, z1] = world.box;
  for (const place of places.values()) {
    expect(place.x).toBeGreaterThanOrEqual(x0);
    expect(place.x).toBeLessThanOrEqual(x1);
    expect(place.z).toBeGreaterThanOrEqual(z0);
    expect(place.z).toBeLessThanOrEqual(z1);
  }
});
