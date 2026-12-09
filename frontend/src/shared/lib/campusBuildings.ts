import carleton from "@/shared/campus/buildings/carleton.json" with { type: "json" };
import mcgill from "@/shared/campus/buildings/mcgill.json" with { type: "json" };
import mcmaster from "@/shared/campus/buildings/mcmaster.json" with { type: "json" };
import ottawa from "@/shared/campus/buildings/ottawa.json" with { type: "json" };
import queensu from "@/shared/campus/buildings/queensu.json" with { type: "json" };
import ubc from "@/shared/campus/buildings/ubc.json" with { type: "json" };
import utsg from "@/shared/campus/buildings/utsg.json" with { type: "json" };
import uwaterloo from "@/shared/campus/buildings/uwaterloo.json" with { type: "json" };
import uwo from "@/shared/campus/buildings/uwo.json" with { type: "json" };

/** A word in an event's location and the place (building) it names. */
export type CampusPlaceAlias = readonly [text: string, placeId: string];

/**
 * One university building events can be at, from the school's building table
 * (`src/shared/campus/buildings/<school>.json`, exported with the campus's 3D world).
 */
export interface CampusBuilding {
  /** A stable key: the official building code where the school has codes. */
  id: string;
  /** The official name, as the school's building list gives it. */
  name: string;
  code: string | null;
  /** Every text that names it in event locations: the code first, then names and nicknames. */
  aliases: readonly string[];
}

/** Every alias of every building, as [text, building id] pairs for `placeMatcher`. */
export function buildingAliases(buildings: readonly CampusBuilding[]): CampusPlaceAlias[] {
  return buildings.flatMap(building => building.aliases.map(alias => [alias, building.id] as const));
}

/** Schools with a building table. Add one by exporting its table and listing it here. */
const BUILDINGS: Record<string, readonly CampusBuilding[]> = { carleton, mcgill, mcmaster, ottawa, queensu, ubc, utsg, uwaterloo, uwo };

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

export interface BuildingResolver {
  buildings: readonly CampusBuilding[];
  /** The building a location names, by the same rule as the campus map; null when it names none. */
  resolve: (location: string) => CampusBuilding | null;
}

const resolvers = new Map<string, BuildingResolver | null>();

/** `school`'s buildings and the resolver for its locations, or null for a school with no building table. */
export function buildingResolver(school: string): BuildingResolver | null {
  if (resolvers.has(school)) return resolvers.get(school)!;
  const buildings = BUILDINGS[school];
  let resolver: BuildingResolver | null = null;
  if (buildings) {
    const byId = new Map(buildings.map(building => [building.id, building]));
    const match = placeMatcher(buildingAliases(buildings));
    // Each distinct location is matched once.
    const seen = new Map<string, CampusBuilding | null>();
    resolver = {
      buildings,
      resolve: location => {
        if (!seen.has(location)) seen.set(location, byId.get(match(location) ?? "") ?? null);
        return seen.get(location)!;
      },
    };
  }
  resolvers.set(school, resolver);
  return resolver;
}
