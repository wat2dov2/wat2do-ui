import { QP } from "@/shared/constants/queryParams";
import { clubPagePath } from "@/shared/constants/routes";
import { schoolPageHref } from "@/shared/constants/schools";

/**
 * Where someone who runs `club` claims it from `currentSchool`'s site: the
 * club's page, on its own school's site, with the claim form already open.
 * From a campus partner's page the link names the partner (its slug), so the
 * claim records which partner brought the club in.
 */
export function claimClubHref(
  club: { id: number; school: string },
  currentSchool: string,
  campusPartner?: string,
): string {
  const query = new URLSearchParams({ [QP.CLAIM_CLUB]: "1" });
  if (campusPartner) query.set(QP.CAMPUS_PARTNER, campusPartner);
  return schoolPageHref(club.school, `${clubPagePath(club.id)}?${query}`, currentSchool);
}

/** Whether a club page's address asks for its claim form to open (a link from `claimClubHref`). */
export function isClaimRequested(searchParams: Pick<URLSearchParams, "get">): boolean {
  return searchParams.get(QP.CLAIM_CLUB) === "1";
}

/** The campus partner a claim link came from, when it came from a partner's page. */
export function claimCampusPartner(searchParams: Pick<URLSearchParams, "get">): string | null {
  return isClaimRequested(searchParams) ? searchParams.get(QP.CAMPUS_PARTNER) || null : null;
}
