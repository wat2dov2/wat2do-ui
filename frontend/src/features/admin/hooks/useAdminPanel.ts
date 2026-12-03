import { useQuery } from "@tanstack/react-query";
import { getPositionSubmissions, getAdminPosterPayouts, getSponsorSubmissions } from "@/features/admin/api/admin.api";
import { useAdminPendingCounts } from "@/features/admin/hooks/useAdminList";
import { useSocialAccounts } from "@/features/admin/hooks/useSocialAccounts";
import { queryKeys } from "@/shared/lib/queryKeys";
import { SUBMISSION_PENDING } from "@/shared/constants/statuses";

const payoutFilters = { page: 1, pageSize: 1, payoutStatus: "pending" } as const;

export function useAdminPanel() {
  const moderation = useAdminPendingCounts(["submissions", "reports", "claims", "clubSubmissions"]);
  const positions = useQuery({ queryKey: queryKeys.positionSubmissions.list(1, SUBMISSION_PENDING), queryFn: () => getPositionSubmissions(1, SUBMISSION_PENDING) });
  const payouts = useQuery({ queryKey: queryKeys.posterPayouts.list(payoutFilters), queryFn: () => getAdminPosterPayouts(payoutFilters) });
  const sponsors = useQuery({ queryKey: queryKeys.sponsorSubmissions.list(1, SUBMISSION_PENDING), queryFn: () => getSponsorSubmissions(1, SUBMISSION_PENDING) });
  const social = useSocialAccounts();
  return {
    counts: {
      eventSubmissions: moderation.counts.submissions ?? null,
      eventReports: moderation.counts.reports ?? null,
      clubSubmissions: moderation.counts.clubSubmissions ?? null,
      claims: moderation.counts.claims ?? null,
      positionSubmissions: positions.data?.total ?? null,
      payouts: payouts.data?.total ?? null,
      sponsorSubmissions: sponsors.data?.total ?? null,
      quietSocialAccounts: social.query.data ? social.summary.quietNotifications : null,
      restrictedSocialAccounts: social.query.data ? social.summary.restricted : null,
    },
    loadFailed: moderation.isError || positions.isError || payouts.isError || sponsors.isError || social.query.isError,
    retry: () => { void moderation.refetch(); void positions.refetch(); void payouts.refetch(); void sponsors.refetch(); void social.query.refetch(); },
  };
}
