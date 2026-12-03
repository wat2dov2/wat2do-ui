import { resolveSchool } from "@/shared/constants/schools";

export const INDEPENDENT_CLUB_TYPE = "independent";

/**
 * Each school's student association, as the `club_type` slug its clubs carry.
 * Every other club is `independent`.
 */
const SCHOOL_CLUB_TYPES: ReadonlyMap<string, string> = new Map(Object.entries({
  uwaterloo: "wusa",
  utsg: "utsu",
  utsc: "scsu",
  utm: "utmsu",
  ubc: "ams",
  tmu: "tmsu",
  ualberta: "uasu",
  ulaval: "cadeul",
  mun: "munsu",
  sfu: "sfss",
  udem: "faecum",
  umanitoba: "umsu",
  mcgill: "ssmu",
  mcmaster: "msu",
  uwo: "usc",
  queensu: "ams",
  carleton: "cusa",
  brocku: "busu",
  concordia: "csu",
  dalhousie: "dsu",
  guelph: "csa",
  wlu: "wlusu",
  yorku: "yfs",
  ucalgary: "su",
  ottawa: "uosu",
  usask: "ussu",
  uwindsor: "uwsa",
  ontariotech: "otsu",
  ocadu: "ocadsu",
  cornell: "sa",
  nyu: "sga",
  upenn: "ua",
  columbia: "ccsc",
  mit: "ua",
  berkeley: "asuc",
}));

export function getSchoolClubType(
  school: string | null | undefined,
): string | null {
  return SCHOOL_CLUB_TYPES.get(resolveSchool(school)) ?? null;
}

export function getClubTypeFilterOptions(
  school: string | null | undefined,
): string[] {
  const mappedTypes = school
    ? [getSchoolClubType(school)].filter((type) => type !== null)
    : [...SCHOOL_CLUB_TYPES.values()];
  return [
    INDEPENDENT_CLUB_TYPE,
    ...Array.from(new Set(mappedTypes)).sort(),
  ];
}
