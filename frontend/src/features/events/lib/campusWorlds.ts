interface CampusWorldModule {
  /** The hashed, long-cached URL of the school's world file. */
  worldUrl: string;
  /** The hashed, long-cached URL of its small picture (`CampusPicture`). */
  pictureUrl: string;
}

/**
 * Schools whose map view is a hand-built 3D world of their campus. Each loads
 * only when its map opens. Add a campus by building its world with
 * `scripts/campus-worlds/build-campus-world.mjs` and its picture with
 * `build-campus-pictures.mjs` beside it, listing its module here and
 * its building table (what events call each place) in `shared/lib/campusBuildings.ts`.
 */
const CAMPUS_WORLDS: Record<string, () => Promise<CampusWorldModule>> = {
  berkeley: () => import("@/features/events/lib/campusWorlds/berkeley"),
  brocku: () => import("@/features/events/lib/campusWorlds/brocku"),
  carleton: () => import("@/features/events/lib/campusWorlds/carleton"),
  columbia: () => import("@/features/events/lib/campusWorlds/columbia"),
  concordia: () => import("@/features/events/lib/campusWorlds/concordia"),
  dalhousie: () => import("@/features/events/lib/campusWorlds/dalhousie"),
  guelph: () => import("@/features/events/lib/campusWorlds/guelph"),
  mcgill: () => import("@/features/events/lib/campusWorlds/mcgill"),
  mcmaster: () => import("@/features/events/lib/campusWorlds/mcmaster"),
  mit: () => import("@/features/events/lib/campusWorlds/mit"),
  mun: () => import("@/features/events/lib/campusWorlds/mun"),
  nyu: () => import("@/features/events/lib/campusWorlds/nyu"),
  ocadu: () => import("@/features/events/lib/campusWorlds/ocadu"),
  ontariotech: () => import("@/features/events/lib/campusWorlds/ontariotech"),
  ottawa: () => import("@/features/events/lib/campusWorlds/ottawa"),
  queensu: () => import("@/features/events/lib/campusWorlds/queensu"),
  tmu: () => import("@/features/events/lib/campusWorlds/tmu"),
  ualberta: () => import("@/features/events/lib/campusWorlds/ualberta"),
  ubc: () => import("@/features/events/lib/campusWorlds/ubc"),
  ucalgary: () => import("@/features/events/lib/campusWorlds/ucalgary"),
  ulaval: () => import("@/features/events/lib/campusWorlds/ulaval"),
  umanitoba: () => import("@/features/events/lib/campusWorlds/umanitoba"),
  umich: () => import("@/features/events/lib/campusWorlds/umich"),
  upenn: () => import("@/features/events/lib/campusWorlds/upenn"),
  uqam: () => import("@/features/events/lib/campusWorlds/uqam"),
  usask: () => import("@/features/events/lib/campusWorlds/usask"),
  utm: () => import("@/features/events/lib/campusWorlds/utm"),
  utsc: () => import("@/features/events/lib/campusWorlds/utsc"),
  utsg: () => import("@/features/events/lib/campusWorlds/utsg"),
  uwaterloo: () => import("@/features/events/lib/campusWorlds/uwaterloo"),
  uwindsor: () => import("@/features/events/lib/campusWorlds/uwindsor"),
  uwo: () => import("@/features/events/lib/campusWorlds/uwo"),
  wlu: () => import("@/features/events/lib/campusWorlds/wlu"),
  yorku: () => import("@/features/events/lib/campusWorlds/yorku"),
};

export function hasCampusWorld(school: string): boolean {
  return Object.hasOwn(CAMPUS_WORLDS, school);
}

export function loadCampusWorldModule(school: string): Promise<CampusWorldModule> {
  const load = CAMPUS_WORLDS[school];
  if (!load) return Promise.reject(new Error(`No campus world for ${school}`));
  return load();
}
