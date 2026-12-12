import { expect, test } from "@playwright/test";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import type { Event } from "../src/shared/types";
import { buildLocationOptions, filterEvents } from "../src/features/search/api/searchService";
import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "../src/features/search/api/filterService";
import { campusPlaces, eventPlacer, otherBuildings, placeAtPoint, placeEvents, type CampusWorldAsset } from "../src/features/events/lib/campusWorld";
import { buildingAliases, buildingResolver, placeMatcher, registerBuildingTable, type CampusPlaceAlias } from "../src/shared/lib/campusBuildings";
import { buildingTable } from "../src/shared/campus/buildingTables.server";
import { clampView, clearViewOffset, projectToWorld, viewOfPlaces, type MapCover, type WorldViewLimits } from "../src/features/events/lib/campusWorldGeometry";
import { hasCampusWorld } from "../src/features/events/lib/campusWorlds";
import { chosenMapPlaces, mapFocus, showsSideBySideMap, SIDE_BY_SIDE_MEDIA, toggleMapPlace } from "../src/features/events/lib/sideBySideMap";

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
    { o: square(100, 40), h: 9, k: 2, s: 5, n: "Engineering Annex" },
  ],
  p: [{ id: "LAKE", n: "Columbia Lake", x: -600, z: 0, h: 2 }],
  a: { water: [], wood: [], pitch: [], park: [], parking: [] },
  r: [[], [], [], [], [], []],
  t: [],
};
/** As a building table gives them: each code, then names; the lake is named by its own name. */
const ALIASES: CampusPlaceAlias[] = [["DC", "DC"], ["Davis Centre", "DC"], ["MC", "MC"], ["SLC", "SLC"], ["Bomber", "SLC"], ["Student Life Centre", "SLC"], ["Gone Hall", "GONE"]];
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
  const placeNamedIn = placeMatcher(ALIASES);
  expect(placeNamedIn("DC 1351")).toBe("DC");
  expect(placeNamedIn("MC-4020")).toBe("MC");
  expect(placeNamedIn("davis centre, room 1302")).toBe("DC");
  expect(placeNamedIn("The Bomber (SLC)")).toBe("SLC");
  // A code inside a word, or in lower case, is not the building.
  expect(placeNamedIn("DCX Lounge")).toBeNull();
  expect(placeNamedIn("ADC room")).toBeNull();
  expect(placeNamedIn("dc library")).toBeNull();
  // The place named first wins: "MC" comes before "DC".
  expect(placeNamedIn("MC 2017, then DC")).toBe("MC");
  expect(placeNamedIn("Online")).toBeNull();
});

test("a geocoded point joins the building it falls in, else the nearest one within the snap distance", () => {
  const places = campusPlaces(WORLD);
  const others = otherBuildings(WORLD);
  expect(others).toHaveLength(2);
  expect([...places.keys()]).toEqual(["DC", "MC", "SLC", "LAKE"]);
  expect(places.get("MC")).toMatchObject({ name: "Mathematics & Computer (MC)", title: "Mathematics & Computer", short: "MC", x: 100, z: 0, top: 22, building: 1 });
  expect(places.get("LAKE")).toMatchObject({ x: -300, z: 0, building: -1 });
  expect(placeAtPoint([2, 3], places.values(), others, 30)).toBe("DC");
  expect(placeAtPoint([125, 0], places.values(), others, 30)).toBe("MC");
  expect(placeAtPoint([200, 0], places.values(), others, 30)).toBeNull();
  // Buildings without a place id are never places.
  expect(placeAtPoint([300, 300], places.values(), others, 30)).toBeNull();
  // A point inside the annex next door is at the annex, however near MC's corner.
  expect(placeAtPoint([100, 32], places.values(), others, 30)).toBeNull();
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
  const others = otherBuildings(WORLD);
  const placeOf = eventPlacer(WORLD, places, others, ALIASES, 30);
  const all = placeEvents(events, placeOf);
  // Zoom names no place, and an alias of a place the world does not have never pins anything: 5 and 8 stay off the map.
  expect(Object.fromEntries([...all].map(([id, placed]) => [id, placed.map(item => item.id)]))).toEqual({ DC: [1, 2], SLC: [3], MC: [4, 6], LAKE: [7] });

  // The map gets the list the filter bar already filtered: free food leaves MC 4020 out.
  const freeFood = filterEvents(events, {
    ...filterStateToStoreValues({ ...EMPTY_FILTER_STATE, freeFoodOnCampus: true }), startFrom: "", goingEventIds: [], campusSeasonOptions: [],
  }, () => "America/Toronto");
  const filtered = placeEvents(freeFood, placeOf);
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

/** The schools with a committed world file. */
const WORLDS = readdirSync(new URL("../src/features/events/assets/campus-worlds/", import.meta.url)).map(file => file.replace(/\.json$/, ""));
// A page has only its own school's table; these tests read every school's.
for (const school of WORLDS) registerBuildingTable(school, buildingTable(school));

function readWorld(school: string): CampusWorldAsset {
  return JSON.parse(readFileSync(new URL(`../src/features/events/assets/campus-worlds/${school}.json`, import.meta.url), "utf8")) as CampusWorldAsset;
}

test("every campus world is listed, and its building table names exactly its building places", () => {
  expect(WORLDS).toEqual(expect.arrayContaining(["utsg", "uwaterloo"]));
  expect(hasCampusWorld("testu")).toBe(false);
  for (const school of WORLDS) {
    expect(hasCampusWorld(school)).toBe(true);
    expect(buildingTable(school)).not.toBeNull();
    const world = readWorld(school);
    const places = campusPlaces(world);
    const tableIds = buildingResolver(school)!.buildings.map(building => building.id).sort();
    expect(tableIds).toEqual([...places.values()].filter(place => place.building >= 0).map(place => place.id).sort());
    // Every place stands inside the pan box, so the camera can reach it.
    const [x0, z0, x1, z1] = world.box;
    for (const place of places.values()) {
      expect(place.x).toBeGreaterThanOrEqual(x0);
      expect(place.x).toBeLessThanOrEqual(x1);
      expect(place.z).toBeGreaterThanOrEqual(z0);
      expect(place.z).toBeLessThanOrEqual(z1);
    }
  }
});

test("real locations clubs wrote land on the right buildings", () => {
  const placedAt = (school: string, locations: string[]) => {
    const world = readWorld(school);
    const aliases = buildingAliases(buildingResolver(school)!.buildings);
    const placed = placeEvents(locations.map((location, index) => event(index + 1, location)), eventPlacer(world, campusPlaces(world), otherBuildings(world), aliases, 30));
    return Object.fromEntries([...placed].map(([id, items]) => [id, items.map(item => item.id)]));
  };
  // "Online (Discord)" stays off the map.
  expect(placedAt("uwaterloo", [
    "E7 2nd floor", "PSE", "SLC Great Hall", "Dana Porter Library", "Grad House", "QNC 1501", "Online (Discord)", "SJU Vanstone Lounge",
  ])).toEqual({ E7: [1, 2], SLC: [3], LIB: [4], GH: [5], QNC: [6], STJ: [8] });
  // The CN Tower is not Chestnut Residence (CN), and the UC Union is its own building beside University College.
  expect(placedAt("utsg", [
    "Bahen Centre, Room 1230", "SS 2118", "MSB 3227", "CN Tower", "William Doo Auditorium, 45 Willcocks Street", "UC Union", "UC 163", "Hart House Great Hall",
  ])).toEqual({ BA: [1], SS: [2], MS: [3], NR: [5], UP: [6], UC: [7], HH: [8] });
  // TD Place is a stadium downtown, not Carleton's Tennis Centre (TD); a history lounge is not the Tory Building; the Ravens' Nest is Alumni Hall's gym.
  expect(placedAt("carleton", [
    "Ollie's Pub & Patio, 1st floor, Nideyinàn", "TD Place", "History lounge, Paterson 433", "Leo's Lounge, Mackenzie Building", "Mackenzie King Estate & Abbey Ruins", "Tory Building, room 446", "Ravens' Nest", "Carleton Raven's Nest",
  ])).toEqual({ NN: [1], PA: [3], ME: [4], TB: [6], AH: [7, 8] });
  // Hamelin Hall is MHN on uOttawa's list; Minto Park and the Brookstreet Hotel are elsewhere in Ottawa; the Terminus is the University Centre's second floor.
  expect(placedAt("ottawa", [
    "Pavillon Hamelin (MHN) Salle 509", "Parc Minto", "Minto Sports Complex (MNO)", "Brookstreet Hotel, Ottawa", "Brooks, Room 314", "Learning Crossroads (CRX), room 307", "Terminus, uOttawa",
  ])).toEqual({ MHN: [1], MNO: [3], BRS: [5], CRX: [6], UCU: [7] });
  // Spigel Hall and the Blind Duck are inside the Davis Building and the Student Centre; "KNL1220" is not Kaneff (KN).
  expect(placedAt("utm", [
    "Spigel Hall", "UTMSU Board Room", "The Blind Duck, UTM", "KNL1220", "MN 1170", "Deerfield Hall (RH A)",
  ])).toEqual({ DV: [1], XR: [2, 3], MN: [5], DH: [6] });
  // The Meeting Place is in the Science Wing; "CC 2150" is a UTM room, not UTSC's child care centre (CC).
  expect(placedAt("utsc", [
    "Meeting Place (SW)", "TPASC Court 1", "CC 2150", "IA 2050", "TV Lounge (SL 167)",
  ])).toEqual({ SW: [1], AQ: [2], IA: [4], SL: [5] });
  // "The PIT" is Architecture's room, not Pitman Hall (PIT); the Thomas Lounge is in Oakham House.
  expect(placedAt("tmu", [
    "ARC-202 (\u201cThe Pit\u201d), 325 Church Street", "the PIT", "Thomas Lounge, Oakham House", "TRSM Commons", "Sears Atrium, 245 Church Street", "Mattamy Athletic Centre",
  ])).toEqual({ ARC: [1], OAK: [3], TRS: [4], ENG: [5], MAC: [6] });
  // Stong Residence is not Stong College; the Scott Religious Centre is part of Central Square.
  expect(placedAt("yorku", [
    "Stong Residence", "Stong 101", "Second Student Center, Room 344", "Ross S202", "Scott Religious Centre Room 209", "Founders Assembly Hall (FC 152)", "York University",
  ])).toEqual({ SR: [1], SC: [2], SSC: [3], "ross-building": [4], CSQ: [5], FC: [6] });
  // "King St N" is a street, not the Science Building (N); "MC 4020" is UW's Math & Computer, not Macdonald House (MC).
  expect(placedAt("wlu", [
    "Kentucky Bourbon & BBQ, 103 King St N, Waterloo", "Room N1059", "MC 4020", "The Turret", "Peters P-327", "Maureen Forrester Recital Hall",
  ])).toEqual({ N: [2], FN: [4], P: [5], M: [6] });
  // The Toldo Lancer Centre (with Lancer Commons, its lobby) is the St. Denis Centre's addition, not the Toldo Health Education Centre (TC); "CC" is not Canterbury College.
  expect(placedAt("uwindsor", [
    "Toldo Lancer Centre, 2555 College Ave", "Toldo Health Education Centre Room 204", "CAW Commons", "CEI 2102", "CC 2150", "Odette Room 123", "Lancer Commons",
  ])).toEqual({ SD: [1, 7], TC: [2], UC: [3], CE: [4], OB: [6] });
  // TMU's "LIB 072" is not the Campus Library (LIB); downtown Charles Hall (CHA) has no building in the north campus world.
  expect(placedAt("ontariotech", [
    "LIB 072, Podium Building, 350 Victoria St, Toronto, ON", "North Campus Library, First Floor", "SHA 131", "CHA 105 | Downtown Campus", "BIT Mezzanine", "SCI2240",
  ])).toEqual({ LIB: [2], SHA: [3], BIT: [5], SCI: [6] });
  // TMU's Mattamy Athletic Centre is not Guelph's Athletics Centre (AC), and a shuttle is not the Hutt Building.
  expect(placedAt("guelph", [
    "Mattamy Athletic Centre, Toronto, ON", "Guelph Gryphons Athletic Center (GGAC)", "PCH South Wing", "Shuttle stop, Gordon St", "MCKN 237", "The Bullring", "OVC Enhanced Clinical Learning, Room 1720",
  ])).toEqual({ AC: [2], UC: [3], MCKN: [5], BULL: [6], ECLA: [7] });
  // Montreal postal codes start with H ("H3A 3H9"), so the Hall Building is named only by its room numbers; the Grey Nuns Annex is not the Grey Nuns Building.
  expect(placedAt("concordia", [
    "BNP Paribas offices, 2001 Blvd Robert-Bourassa, Montréal, QC H3A 3H9", "H-655 Conference Room", "H655.03", "Grey Nuns Annex, Room 2.221, 1211-1215 St-Mathieu St.", "4TH SPACE (LB-103)", "JMSB 5.275", "B-Annex Lounge", "Jane & Eric Molson Arena",
  ])).toEqual({ H: [2, 3], LB: [5], MB: [6], B: [7] });
  // The pavilion at 115 McCaul is not the Sharp Centre for Design over the Main Building at 100 McCaul; a bare room number names no building.
  expect(placedAt("ocadu", [
    "Room 506 (MCA), Main Building / Rosalie Sharp Centre for Design, 100 McCaul Street", "Rosalie Sharp Pavillion (MCD)", "MCC110 (113 McCaul Street)", "Student Living Room, 8th floor, 230 Richmond Street West", "Onsite Gallery (RHD), 199 Richmond Street West", "Room 230",
  ])).toEqual({ MCA: [1], RSP: [2], MCC: [3], RHB: [4], ONS: [5] });
  // UQAM's one-letter codes count only as room numbers or in brackets ("A-2030", "J-M400", "(Q)"); McGill's halls stay off UQAM's map.
  expect(placedAt("uqam", [
    "Café Aquin (A-2030)", "J-M400", "Centre Pierre-Péladeau (Q), Salon orange", "DS-1950, Pavillon J.-A.-DeSève", "Plan B: Parc Lafontaine", "Love Competition Hall", "Gymnase Mitchell", "Café Le Philanthrope (N-S1100)",
  ])).toEqual({ A: [1], J: [2], Q: [3], DS: [4], N: [8] });
  // Brock's room forms name their building ("MCC303" is Mackenzie Chown C Block); "St. Catharines" and the Canada Games Park are not Brock buildings; the Makerspace is RFP 203.
  expect(placedAt("brocku", [
    "Pond Inlet, Brock University", "Mackenzie Chown C Block Room 303 (MCC303)", "Club House (TH 252A)", "Goodman Atrium", "118 Glenridge Ave, St. Catharines, ON", "Canada Games Park", "DEC 12 at the Warehouse", "Brock Makerspace",
  ])).toEqual({ MC: [1, 2], TH: [3], GSB: [4], RFP: [8] });
  // Laval has a Grand Salon in the Moraud pavilion too, so only its pavilion names it; Montréal's CEPSUM is not on Laval's campus.
  expect(placedAt("ulaval", [
    "DKN-0450", "Grand salon du pavillon Moraud, 2275 rue de l'Université", "Grand Salon du Desjardins", "L'Exocytose du Vandry", "Stationnement du PEPS", "CEPSUM", "Pub Universitaire",
  ])).toEqual({ DKN: [1], PBM: [2], ADJ: [3, 7], VND: [4], PEPS: [5] });
  // Dalhousie gives no codes but SUB, so places are named; "N Building" alone would match "Education Building", so only "the N Building" names it.
  expect(placedAt("dalhousie", [
    "Collaborative Health and Education Building (CHEB) Room C140", "N321 Enviro Lounge, 3rd Floor of the N Building", "McInnes Room, SUB", "Goldberg 430 (Slonim Room)", "Wickwire Field", "Tupper Theatre B", "Emera IDEA Building Atrium, Sexton Campus",
  ])).toEqual({ "cheb": [1], "building-n": [2], "SUB": [3], "goldberg": [4], "tupper": [6], "emera-idea": [7] });
  // QC is Queen's College only by name, never Quebec's "QC"; "Science" alone is not the Science Building (it is in "Health Sciences Centre"); "En ligne" is not EN.
  expect(placedAt("mun", [
    "Québec City, QC", "The Works Field House", "The Loft (UC-3013)", "SN-2109", "EN 3002", "En ligne", "AA 1045", "Great Hall, Queen's College", "Health Sciences Centre (Faculty of Nursing Entrance)",
  ])).toEqual({ FH: [2], UC: [3], SN: [4], EN: [5], A: [7], QC: [8] });
  // "Earth Science" is not Science B, and "AB" is Alberta, never a building.
  expect(placedAt("ucalgary", [
    "Mac Hall, The Den", "Earth Science 162", "ICT 102", "Taylor Family Digital Library", "Calgary, AB", "Science B 148", "Red Gym", "Online (Zoom)",
  ])).toEqual({ MH: [1], ES: [2], ICT: [3], TFDL: [4], SB: [6], KNA: [7] });
  // Spinks is Thorvaldson's addition and the GSA Commons is in the Emmanuel & St. Chad building; the Huskies' games at Winnipeg's Duckworth Centre are not on campus.
  expect(placedAt("usask", [
    "Arts Tunnel", "Louis' Pub", "Thorv S311 (Spinks addition)", "GSA Commons", "Duckworth Centre, Winnipeg, MB", "Health Sciences Room 1B21", "Merlis Belcher Place - Community Rink", "Holiday Inn on College Drive (bus departs 4 PM)",
  ])).toEqual({ ARTS: [1], mub: [2], THORV: [3], "emmanuel-st-chad": [4], HLTH: [6], "merlis-belsher": [7] });
  // EITC rooms name their wing, VW Social Club is in University Centre, and "Frontier" is not the Tier Building.
  expect(placedAt("umanitoba", [
    "EITC E2-229", "E3-270", "SSA Lounge (209 Armes)", "VW Social Club", "Tier 313", "Frontier College", "IG Wealth Management Centre", "Wayne Fleming Arena",
  ])).toEqual({ "eitc-e2": [1], "eitc-e3": [2], armes: [3], "university-centre": [4], tier: [5], igac: [7], "max-bell": [8] });
  // KHRA (once ECHA) is the Kipnes Academy, Dewey's is in the North Power Plant, and "Muttart Conservatory" is not the Tory Building.
  expect(placedAt("ualberta", [
    "KHRA 2-150", "ECHA/KHRA", "Dewey's", "Muttart Conservatory", "Tory 2-58", "Carruthers Student Commons", "Online (MS Teams)", "ETLC Solarium",
  ])).toEqual({ khra: [1, 2], NPP: [3], tory: [5], BUS: [6], ETLC: [8] });
  // U-M names: Mason Hall rooms by MH, Ross rooms by their R-number; "The Diag" is open ground, not a building.
  expect(placedAt("umich", [
    "MH 1449", "3463 Mason Hall", "R1220", "Trotter Multicultural Center", "The Diag", "NUB 1528", "Michigan Union, Pendleton Room", "Online (Zoom)",
  ])).toEqual({ "mason-hall": [1, 2], ross: [3], trotter: [4], nub: [6], "michigan-union": [7] });
  // Penn's codes (JMHH, SHDH) and house names; Casa Latina is in the ARCH, and the Rodin Museum is not Rodin College House.
  expect(placedAt("upenn", [
    "JMHH F55", "SHDH 1201", "Gutmann 5th Floor Kitchen", "Casa Latina", "Rodin Museum", "Houston Hall, Bodek Lounge", "Penn Women's Center", "Rodin Rooftop Lounge",
  ])).toEqual({ JMHH: [1], SHDH: [2], "gutmann-house": [3], ARCH: [4], "houston-hall": [6], "locust-house": [7], RODN: [8] });
  // Columbia: Rennert Hall is the Kraft Center, but Robert K. Kraft Field is at Baker; "Hamilton Heights" is not Hamilton Hall.
  expect(placedAt("columbia", [
    "Lerner Satow Room", "Hamilton 702", "Rennert", "Robert K Kraft Field", "Hamilton Heights", "IAB 1501", "Postcrypt Coffeehouse", "Schiller Court at Levien Gymnasium",
  ])).toEqual({ lerner: [1], hamilton: [2], kraft: [3], iab: [6], "st-pauls": [7], "university-hall": [8] });
  // Berkeley: HFA rooms and the QARC are in Hearst Field Annex, SERC in the Student Union; "Sproul Rooms" at I-House is not Sproul Plaza.
  expect(placedAt("berkeley", [
    "HFA D33", "QARC", "SERC Space, MLK BNorth", "Sproul Rooms, International House", "Upper Sproul", "Dwinelle 145", "UC Davis", "SOCS 151",
  ])).toEqual({ hfa: [1, 2], mlk: [3], "i-house": [4], "sproul-hall": [5], dwinelle: [6], socs: [8] });
  // NYU: The NEST is in Kimmel (Abu Dhabi's "The Nest" in building A5 is not), UC/LC rooms are Tisch Hall's, and Paulson Auditorium is in KMC, not the Paulson Center.
  expect(placedAt("nyu", [
    "The NEST", "KMC 2-60", "UC-25", "Paulson Auditorium", "The Nest, room 204, Social Science Building A5", "GCASL 461", "Espacio de Culturas, 53 Washington Square South", "Bobst Library", "370 Jay St",
  ])).toEqual({ KIMM: [1], KMEC: [2, 4], TISC: [3], GCASL: [6], KJCC: [7], BOBS: [8] });
  // MIT names buildings by number: room 32-124 is Stata's, not building 2's, and "Building 26" is not "Building 2". The Johnson
  // Athletics Center is left off the table: the geocoder's fallback point for MIT falls inside it.
  expect(placedAt("mit", [
    "10-250", "Room 1-246", "32-124", "Building 26, Kolker Room 414", "Building 2, Room 449", "Stud 407", "E40-496 (Pye Room)", "Harvard Science Center, Room 507", "Rainbow Lounge (50-250)", "MIT Johnson Ice Rink",
  ])).toEqual({ 10: [1], 1: [2], 32: [3], 26: [4], 2: [5], W20: [6], E40: [7], 50: [9] });
});

test("pressing a building on the map beside the list toggles it in the location filter", () => {
  const events = [
    event(1, "DC 1351"),
    event(2, "Davis Centre"),
    event(3, "SLC Great Hall"),
    event(4, "MC 4020"),
    event(5, "Columbia Lake fields"),
    event(6, "Zoom"),
  ];
  const byPlace = placeEvents(events, eventPlacer(WORLD, campusPlaces(WORLD), otherBuildings(WORLD), ALIASES, 30));
  const options = buildLocationOptions(events, null, [], "uwaterloo");
  const press = (selected: string[], placeId: string) => toggleMapPlace(selected, byPlace.get(placeId) ?? [], options);

  // All locations becomes just the building pressed; both of DC's spellings are the one building.
  expect(press([], "DC")).toEqual(["building:DC"]);
  expect(press(["building:DC"], "SLC")).toEqual(["building:DC", "building:SLC"]);
  expect(press(["building:DC", "building:SLC"], "DC")).toEqual(["building:SLC"]);
  // Unpicking the last one is All locations again.
  expect(press(["building:SLC"], "SLC")).toEqual([]);
  // A place no building names is picked by its own text.
  expect(press([], "LAKE")).toEqual(["Columbia Lake fields"]);
  // Picking every place by hand is All again.
  const allButMc = options.map(option => option.value).filter(value => value !== "building:MC");
  expect(press(allButMc, "MC")).toEqual([]);

  // The filter's places stand out on the map: none while it holds All.
  expect(chosenMapPlaces([], byPlace)).toEqual([]);
  expect(chosenMapPlaces(["building:DC", "Columbia Lake fields"], byPlace)).toEqual(["DC", "LAKE"]);
  expect(chosenMapPlaces(["Zoom"], byPlace)).toEqual([]);
});

test("the event open in the drawer is flown to at its building, or noted as not on the map", () => {
  const placeOf = eventPlacer(WORLD, campusPlaces(WORLD), otherBuildings(WORLD), ALIASES, 30);
  const atDc = event(1, "DC 1351");
  const geocoded = event(2, "Room 101", { map_coordinates: coordinatesAt(100, 5) } as Partial<Event>);
  const online = event(3, "Zoom");
  const tba = event(4, null);
  expect(mapFocus(atDc, placeOf)).toEqual({ event: atDc, placeId: "DC" });
  expect(mapFocus(geocoded, placeOf)).toEqual({ event: geocoded, placeId: "MC" });
  expect(mapFocus(online, placeOf)).toEqual({ event: online, placeId: null });
  expect(mapFocus(tba, placeOf)).toEqual({ event: tba, placeId: null });
  // Nothing open, or the world still loading, shows nothing.
  expect(mapFocus(null, placeOf)).toBeNull();
  expect(mapFocus(atDc, null)).toBeNull();

  // One place is flown to up close, several are all brought into view around the middle of their box.
  const current = { distance: 1500, tilt: 1 };
  expect(viewOfPlaces([], current, false)).toBeNull();
  expect(viewOfPlaces([[100, 0]], current, false)).toEqual({ x: 100, z: 0, distance: 700, tilt: 1 });
  expect(viewOfPlaces([[0, 0], [100, 0], [0, 100]], current, false)).toEqual({ x: 50, z: 50, distance: 460, tilt: 1 });
  expect(viewOfPlaces([[-600, 0], [600, 0]], current, false)?.distance).toBe(1600);
});

test("the map beside the list is only for wide windows, campuses with a world, and the accounts trying it", () => {
  expect(showsSideBySideMap({ wide: true, school: "uwaterloo", allowed: true })).toBe(true);
  // A narrow window keeps today's page.
  expect(showsSideBySideMap({ wide: false, school: "uwaterloo", allowed: true })).toBe(false);
  // A school without a 3D campus keeps today's page.
  expect(hasCampusWorld("testu")).toBe(false);
  expect(showsSideBySideMap({ wide: true, school: "testu", allowed: true })).toBe(false);
  // Everyone the API does not let see it, signed out included, keeps today's page.
  expect(showsSideBySideMap({ wide: true, school: "uwaterloo", allowed: false })).toBe(false);
  // "Wide" is the site's desktop breakpoint, where the top bar becomes the desktop one.
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  expect(css).toContain("--breakpoint-nav: 64rem;");
  expect(SIDE_BY_SIDE_MEDIA).toBe("(min-width: 64rem)");
});

test("the events page never downloads the 3D campus with its own code: only the reader who gets the map loads it", () => {
  const source = new URL("../src/", import.meta.url);
  const resolve = (from: URL, specifier: string): URL | null => {
    const base = specifier.startsWith("@/") ? new URL(specifier.slice(2), source) : specifier.startsWith(".") ? new URL(specifier, from) : null;
    if (!base) return null;
    for (const suffix of ["", ".ts", ".tsx", "/index.ts", "/index.tsx"]) {
      const candidate = new URL(base.href + suffix);
      if (/\.(ts|tsx|json|css)$/.test(candidate.pathname) && existsSync(candidate)) return candidate;
    }
    throw new Error(`cannot resolve ${specifier} from ${from.pathname}`);
  };
  /** Every module a file imports statically, as the bundler puts them in its own chunks: files under src/ and packages. */
  const staticImports = (entry: string) => {
    const reached = new Set<string>();
    const packages = new Set<string>();
    const visit = (file: URL) => {
      if (reached.has(file.href)) return;
      reached.add(file.href);
      if (!/\.tsx?$/.test(file.pathname)) return;
      const imports = readFileSync(file, "utf8").matchAll(/^\s*(?:import|export)\s+(?!type\s)(?:[^;]*?\sfrom\s+)?["']([^"']+)["']/gm);
      for (const [, specifier] of imports) {
        const target = resolve(file, specifier);
        if (target) visit(target);
        else packages.add(specifier.startsWith("@") ? specifier.split("/").slice(0, 2).join("/") : specifier.split("/")[0]);
      }
    };
    visit(new URL(entry, source));
    return { files: [...reached].map(href => href.slice(source.href.length)), packages };
  };
  const THREE_D = /SideBySideMap\.tsx|CampusWorldMap|campusWorldScene|useCampusWorld|campus-worlds\//;

  const page = staticImports("features/events/pages/EventsPageContainer.tsx");
  expect(page.files).toEqual(expect.arrayContaining([
    "features/events/hooks/useSideBySideMap.ts",
    "features/events/components/EventsBrowseViews.tsx",
    "features/events/components/EventDetailsModal.tsx",
  ]));
  expect(page.files.filter(file => THREE_D.test(file))).toEqual([]);
  expect(page.packages.has("three")).toBe(false);
  // The map beside the list, loaded on its own, is what brings three.js.
  const map = staticImports("features/events/components/SideBySideMap.tsx");
  expect(map.files.filter(file => THREE_D.test(file)).length).toBeGreaterThan(0);
  expect(map.packages.has("three")).toBe(true);
});
