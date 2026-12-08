import type { CampusPlaceAlias } from "@/features/events/lib/campusWorld";

interface CampusWorldModule {
  /** The hashed, long-cached URL of the school's world file. */
  worldUrl: string;
  aliases: readonly CampusPlaceAlias[];
}

/**
 * Schools whose map view is a hand-built 3D world of their campus. Each loads
 * only when its map opens. Add a campus by building its world with
 * `scripts/campus-worlds/build-campus-world.mjs` and listing its module here.
 */
const CAMPUS_WORLDS: Record<string, () => Promise<CampusWorldModule>> = {
  uwaterloo: () => import("@/features/events/lib/campusWorlds/uwaterloo"),
};

export function hasCampusWorld(school: string): boolean {
  return Object.hasOwn(CAMPUS_WORLDS, school);
}

export function loadCampusWorldModule(school: string): Promise<CampusWorldModule> {
  const load = CAMPUS_WORLDS[school];
  if (!load) return Promise.reject(new Error(`No campus world for ${school}`));
  return load();
}
