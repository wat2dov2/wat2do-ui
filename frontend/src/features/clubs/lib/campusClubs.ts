/**
 * Whether the campus runs club `clubId`, as `campusClubIds` (the school's
 * campus clubs, `useCampusClubIds`) says; never while the reader sees every
 * club as a club (null).
 */
export function isCampusClub(clubId: number | null | undefined, campusClubIds: ReadonlySet<number> | null): boolean {
  return clubId != null && campusClubIds !== null && campusClubIds.has(clubId);
}
