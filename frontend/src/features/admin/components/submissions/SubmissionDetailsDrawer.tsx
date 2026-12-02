import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ExternalLink } from "lucide-react";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
  DrawerFooter,
} from "@/shared/ui/drawer";
import { DrawerBody, Section, Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Inert } from "@/shared/ui/inert";
import { Separator } from "@/shared/ui/separator";
import { SUBMISSION_PENDING } from "@/shared/constants/statuses";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { EventSubmission } from "@/shared/types";
import { getClubById } from "@/features/clubs";
import { EventDetailsBody, buildSubmittedPreviewEvent } from "@/features/events";
import { AdminStatusBadge } from "@/features/admin/components/shared/AdminStatusBadge";
import { SubmittedFields } from "@/features/admin/components/submissions/SubmittedFields";
import { submissionEventHref } from "@/features/admin/lib/submissionEvent";

interface SubmissionDetailsDrawerProps {
  submission: EventSubmission | null | undefined;
  isOpen: boolean;
  onClose: () => void;
  onApprove: (submission: EventSubmission) => void | Promise<void>;
  onRejectClick: (submission: EventSubmission) => void;
  isApproving?: boolean;
}

/**
 * A submission as its event page will show it (the same layout the event
 * drawer and page use, inert), then every value it holds, with the review
 * actions; once approved, a link to the published event.
 */
export function SubmissionDetailsDrawer({
  submission,
  isOpen,
  onClose,
  onApprove,
  onRejectClick,
  isApproving = false,
}: SubmissionDetailsDrawerProps) {
  const { t } = useTranslation();
  const clubId = submission?.eventData.club_id ?? null;
  const { data: club } = useQuery({
    queryKey: queryKeys.clubs.detail(clubId ?? 0),
    queryFn: () => getClubById(clubId!),
    enabled: isOpen && clubId != null,
  });
  const previewEvent = useMemo(
    () =>
      submission
        ? buildSubmittedPreviewEvent({
            school: submission.school,
            eventData: submission.eventData,
            club,
            clubName: submission.clubName,
            submittedAt: submission.submittedAt,
          })
        : null,
    [submission, club],
  );

  if (!submission || !previewEvent) return null;
  const eventHref = submissionEventHref(submission);
  const isPending = submission.status === SUBMISSION_PENDING;

  return (
    <Drawer open={isOpen} onOpenChange={(open) => !open && onClose()}>
      <DrawerContent size="detail">
        <DrawerHeader className="text-left">
          <Stack direction="horizontal" align="center" gap={2} wrap>
            <DrawerTitle>{t("admin.submissionDetails")}</DrawerTitle>
            <AdminStatusBadge status={submission.status} />
          </Stack>
          <DrawerDescription>{t("admin.reviewSubmissionDetails")}</DrawerDescription>
        </DrawerHeader>

        <Separator />

        <DrawerBody>
          <Section variant="divided" title={t("admin.eventPagePreview")}>
            <Inert>
              <EventDetailsBody event={previewEvent} school={submission.school} />
            </Inert>
          </Section>
          <SubmittedFields submission={submission} />
        </DrawerBody>

        {(isPending || eventHref) && (
          <DrawerFooter>
            <Stack direction="horizontal" gap={2} justify="end">
              {eventHref && (
                <Button variant="outline" asChild>
                  <a href={eventHref} target="_blank" rel="noopener noreferrer">
                    <ExternalLink className="size-4" />
                    {t("admin.viewEvent")}
                  </a>
                </Button>
              )}
              {isPending && (
                <>
                  <Button
                    variant="outline"
                    onClick={() => onRejectClick(submission)}
                    className="text-destructive hover:text-destructive hover:bg-surface-hover"
                    disabled={isApproving}
                  >
                    {t("admin.reject")}
                  </Button>
                  <LoadingButton
                    onClick={() => onApprove(submission)}
                    isLoading={isApproving}
                    loadingText={t("common.pleaseWait")}
                  >
                    {t("admin.approve")}
                  </LoadingButton>
                </>
              )}
            </Stack>
          </DrawerFooter>
        )}
      </DrawerContent>
    </Drawer>
  );
}
