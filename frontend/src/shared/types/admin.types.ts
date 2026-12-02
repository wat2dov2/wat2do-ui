/**
 * Status unions derived from shared/constants/statuses.ts (mirrors backend
 * Literals). Runtime lists come from /meta/constants; these types are for
 * compile-time safety.
 */

import type { REPORT_STATUSES, SUBMISSION_STATUSES } from "@/shared/constants/statuses";
import type { ApiEventCreate } from "@/shared/generated";

/** Derived from REPORT_STATUSES constant tuple */
export type ReportStatus = (typeof REPORT_STATUSES)[number];

export interface ReportedEvent {
  eventTitle?: string | null;
  school?: string | null;
  id: string;
  eventId: number;
  reportedBy: string | null;
  reportedAt: string;
  reason: string;
  status: ReportStatus;
}

export type SubmissionStatus = (typeof SUBMISSION_STATUSES)[number];

export interface EventSubmission {
  clubName?: string | null;
  school?: string | null;
  id: string;
  eventData: ApiEventCreate;
  /** The submitter's email, else their user id: who the table names. */
  submittedBy: string;
  submittedByEmail: string | null;
  userId: string | null;
  submittedAt: string;
  reviewedAt: string | null;
  status: SubmissionStatus;
  rejectionReason?: string;
  /** The event its approval published; null until then, or once that event is deleted. */
  eventId: number | null;
}
