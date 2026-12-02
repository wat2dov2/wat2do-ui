import { eventPagePath } from "@/features/events/lib/eventUrls";
import { SUBMISSION_APPROVED } from "@/shared/constants/statuses";
import { getCurrentSchool, schoolPageHref } from "@/shared/constants/schools";
import type { EventSubmission } from "@/shared/types";

/**
 * The published page of the event an approved submission created, on its
 * school's site, or null while there is none (not approved yet, or the event
 * was deleted since).
 */
export function submissionEventHref(submission: EventSubmission): string | null {
  if (submission.status !== SUBMISSION_APPROVED || submission.eventId == null) return null;
  return schoolPageHref(submission.school, eventPagePath(submission.eventId), getCurrentSchool());
}
