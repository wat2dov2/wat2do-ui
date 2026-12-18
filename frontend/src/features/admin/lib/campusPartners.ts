import type { AdminCampusPartner, CampusPartnerKind } from "@/features/admin/api/admin.api";

/** Who a campus partner is: the offices that reach every club at a school. */
export const CAMPUS_PARTNER_KINDS = ["clubs_office", "residence_life", "orientation"] as const satisfies readonly CampusPartnerKind[];

/** The partners' headline numbers: how many there are, the clubs they onboarded, and clubs onboarded per partner. */
export function campusPartnerTotals(partners: readonly AdminCampusPartner[]) {
  const clubsOnboarded = partners.reduce((sum, partner) => sum + partner.clubs_onboarded, 0);
  return {
    partners: partners.length,
    clubsOnboarded,
    // One decimal place: a handful of partners rarely divides evenly.
    clubsPerPartner: partners.length === 0 ? 0 : Math.round((clubsOnboarded / partners.length) * 10) / 10,
  };
}
