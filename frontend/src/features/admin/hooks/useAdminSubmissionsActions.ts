import { useState, useCallback } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { queryKeys } from "@/shared/lib/queryKeys";
import { updateEventSubmission } from "@/features/admin/api/admin.api";
import type { EventSubmission } from "@/shared/types";

interface UseAdminSubmissionsActionsOptions {
  /** A submission was rejected: its details have nothing left to act on. */
  onRejected: (submissionId: string) => void;
}

export function useAdminSubmissionsActions({
  onRejected,
}: UseAdminSubmissionsActionsOptions) {
  const [approvingId, setApprovingId] = useState<string | null>(null);
  const [rejectSubmissionId, setRejectSubmissionId] = useState<string | null>(null);
  const [rejectionReason, setRejectionReason] = useState("");
  const queryClient = useQueryClient();

  // An approved submission's details stay open, now with the event it published to open.
  const handleApprove = useCallback(
    async (submission: EventSubmission) => {
      setApprovingId(submission.id);
      try {
        const reviewed = await updateEventSubmission(submission.id, "approved");
        // A write's row carries no school or club name: keep what the details already show.
        queryClient.setQueryData<EventSubmission>(
          queryKeys.admin.submission(submission.id),
          (shown) => ({
            ...(shown ?? submission),
            status: reviewed.status,
            reviewedAt: reviewed.reviewedAt,
            eventId: reviewed.eventId,
          }),
        );
        await queryClient.invalidateQueries({ queryKey: queryKeys.admin.all });
        await queryClient.invalidateQueries({ queryKey: queryKeys.events.all });
      } catch (err) {
        console.error("Failed to approve submission:", err);
      } finally {
        setApprovingId(null);
      }
    },
    [queryClient],
  );

  const handleRejectClick = useCallback((submission: EventSubmission) => {
    setRejectSubmissionId(submission.id);
    setRejectionReason("");
  }, []);

  const handleRejectConfirm = useCallback(
    async () => {
      if (!rejectSubmissionId || !rejectionReason.trim()) return;
      try {
        await updateEventSubmission(rejectSubmissionId, "rejected", rejectionReason.trim());
        await queryClient.invalidateQueries({ queryKey: queryKeys.admin.all });
      } catch (err) {
        console.error("Failed to reject submission:", err);
        return;
      }
      const rejectedId = rejectSubmissionId;
      setRejectSubmissionId(null);
      setRejectionReason("");
      onRejected(rejectedId);
    },
    [rejectSubmissionId, rejectionReason, queryClient, onRejected],
  );

  return {
    approvingId,
    rejectSubmissionId,
    setRejectSubmissionId,
    rejectionReason,
    setRejectionReason,
    handleApprove,
    handleRejectClick,
    handleRejectConfirm,
  };
}
