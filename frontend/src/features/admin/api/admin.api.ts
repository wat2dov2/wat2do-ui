/**
 * Admin API
 * Handles all admin-related data operations via the backend.
 */

import type {
  EventSubmission,
  ReportedEvent,
  Club,
  ClubStatus,
  SubmissionStatus,
} from "@/shared/types";
import type {
  ApiAdminClubResponse,
  ApiAdminPayoutDetail,
  ApiEventCreate,
  ApiReportResponse,
  ApiSubmissionResponse,
  ApiPositionSubmissionResponse,
  ApiPositionSubmissionPage,
  ApiInstagramPublishBatchPublish,
  ApiInstagramPublishBatchResponse,
  ApiInstagramPublishBatchUpdate,
  ApiInstagramAccountStatsResponse,
  ApiInstagramSongCreate,
  ApiInstagramSongResponse,
  ApiFollowCandidateDecision,
  ApiFollowCandidateDecisionsResponse,
  ApiPaginatedAdminClubsResponse,
  ApiPaginatedFollowCandidateResponse,
  ApiPaginatedAutomatedFollowResponse,
  ApiPaginatedFollowedAccountEventResponse,
  ApiPaginatedInstagramPublishBatchSummaryResponse,
  ApiPaginatedPosterPayoutResponse,
  ApiPayoutCsvExportResponse,
  ApiPayoutStatusUpdate,
  ApiPosterPayoutResponse,
} from "@/shared/generated";
import {
  createClubAPI,
  updateClubAPI,
  deleteClubAPI,
  normalizeClub,
  type ClubSaveOptions,
} from "@/features/clubs";
import { api, type PaginatedApiResponse } from "@/shared/services/apiClient";
import { getQueryClient } from "@/shared/lib/queryClient";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { Event } from "@/shared/types";
import type { components, operations } from "@/shared/generated/api-types";
import { ADMIN_ITEMS_PER_PAGE } from "@/features/admin/constants";

export async function getPositionSubmissions(page = 1, status?: string, school?: string, search?: string) {
  const params = new URLSearchParams({ page: String(page), page_size: String(ADMIN_ITEMS_PER_PAGE) });
  if (status) params.set("submission_status", status);
  if (school) params.set("school", school);
  if (search) params.set("search", search);
  return api.get<ApiPositionSubmissionPage>("/position-submissions/?" + params.toString());
}

export function reviewPositionSubmission(id: string, status: "approved" | "rejected", rejectionReason?: string) {
  return api.patch<ApiPositionSubmissionResponse>("/position-submissions/" + id, { status, rejection_reason: rejectionReason });
}

// Re-export types for convenience
export type { ReportedEvent };

// ── Mappers ─────────────────────────────────────────────────────────

function toReportedEvent(row: ApiReportResponse): ReportedEvent {
  return {
    school: row.school,
    id: row.id,
    eventId: row.event_id,
    eventTitle: row.event_title,
    reportedBy: row.user_id,
    reportedAt: row.reported_at,
    reason: row.reason,
    status: row.status as ReportedEvent["status"],
  };
}

function toEventSubmission(row: ApiSubmissionResponse): EventSubmission {
  return {
    clubName: row.club_name,
    school: row.school,
    id: row.id,
    eventData: row.event_data as ApiEventCreate,
    submittedBy: row.submitted_by_email || row.user_id || "",
    submittedByEmail: row.submitted_by_email ?? null,
    userId: row.user_id,
    submittedAt: row.submitted_at,
    reviewedAt: row.reviewed_at ?? null,
    status: row.status as EventSubmission["status"],
    rejectionReason: row.rejection_reason ?? undefined,
    eventId: row.event_id ?? null,
  };
}

// ── Club mutations ─────────────────────────────────────────

export async function adminCreateClub(club: Club, options: ClubSaveOptions): Promise<Club> {
  return createClubAPI({
    club_name: club.club_name,
    categories: club.categories,
    club_page: club.club_page,
    ig: club.ig,
    discord: club.discord,
    club_type: club.club_type,
    logo_url: club.logo_url,
    school: club.school,
  }, options);
}

export async function adminUpdateClub(club: Club): Promise<Club> {
  return updateClubAPI(club, {
    club_name: club.club_name,
    categories: club.categories,
    club_page: club.club_page,
    ig: club.ig,
    discord: club.discord,
    club_type: club.club_type,
    logo_url: club.logo_url,
    school: club.school,
  });
}

export async function adminDeleteClub(clubId: number): Promise<void> {
  await deleteClubAPI(clubId);
}

/**
 * Removes a club its school should never have listed: its Instagram account is unfollowed
 * for that school and never followed again, and the club and its events are deleted.
 */
export async function adminRemoveClub(clubId: number): Promise<void> {
  await api.post<void>(`/clubs/${clubId}/remove`);
  const queryClient = getQueryClient();
  await Promise.all([
    queryClient.invalidateQueries({ queryKey: queryKeys.admin.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.clubs.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.events.all }),
    queryClient.invalidateQueries({ queryKey: queryKeys.instagramPublishing.followCandidates() }),
    queryClient.invalidateQueries({ queryKey: queryKeys.instagramPublishing.automatedFollows() }),
  ]);
}

// ── Reported Events API ─────────────────────────────────────────────

export interface AdminListFilters {
  page: number;
  pageSize: number;
  search?: string;
  school?: string;
  status?: string;
  category?: string;
}

async function getAdminPage<T>(path: string, filters: AdminListFilters, statusKey = "status") {
  const params = new URLSearchParams({ page: String(filters.page), page_size: String(filters.pageSize) });
  for (const key of ["search", "school", "category"] as const) {
    if (filters[key]) params.set(key, filters[key]);
  }
  if (filters.status && filters.status !== "all") params.set(statusKey, filters.status);
  return api.get<PaginatedApiResponse<T>>(`${path}?${params}`);
}

export function getDiscoveryQueries(filters: AdminListFilters) {
  return getAdminPage<components["schemas"]["DiscoveryQueryResponse"]>("/discovery-queries/", filters);
}

export function getIngestionLatency(days: number) {
  return api.get<components["schemas"]["IngestionLatencyResponse"]>(`/ingestion-latency/?days=${days}`);
}

export function getAdminEventsPage(filters: AdminListFilters) {
  return getAdminPage<Event>("/events/admin", filters);
}

export async function getReportedEvents(filters: AdminListFilters) {
  const page = await getAdminPage<ApiReportResponse>("/reports/", filters, "report_status");
  return { ...page, items: page.items.map(toReportedEvent) };
}

export async function updateEventReport(id: string, status: Exclude<ReportedEvent["status"], "pending">): Promise<void> {
  await api.patch(`/reports/${id}`, { status });
}

// ── Event Submissions API ───────────────────────────────────────────

export async function getEventSubmissions(filters: AdminListFilters) {
  const page = await getAdminPage<ApiSubmissionResponse>("/submissions/", filters, "submission_status");
  return { ...page, items: page.items.map(toEventSubmission) };
}

export async function getEventSubmission(id: string) {
  return toEventSubmission(await api.get<ApiSubmissionResponse>(`/submissions/${id}`));
}

export async function updateEventSubmission(
  id: string,
  status: SubmissionStatus,
  rejectionReason?: string,
): Promise<EventSubmission> {
  const row = await api.patch<ApiSubmissionResponse>(`/submissions/${id}`, {
    status,
    rejection_reason: rejectionReason ?? null,
  });
  return toEventSubmission(row);
}

// ── Instagram Publishing API ───────────────────────────────────────

export async function getInstagramPublishBatches(
  page: number,
  pageSize: number,
): Promise<ApiPaginatedInstagramPublishBatchSummaryResponse> {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(pageSize),
  });
  return api.get<ApiPaginatedInstagramPublishBatchSummaryResponse>(
    `/instagram-publishing/batches/?${params.toString()}`,
  );
}

export async function getInstagramPublishBatch(
  id: string,
): Promise<ApiInstagramPublishBatchResponse> {
  return api.get<ApiInstagramPublishBatchResponse>(
    `/instagram-publishing/batches/${id}`,
  );
}

export async function updateInstagramPublishBatch(
  id: string,
  data: ApiInstagramPublishBatchUpdate,
): Promise<ApiInstagramPublishBatchResponse> {
  return api.patch<ApiInstagramPublishBatchResponse>(
    `/instagram-publishing/batches/${id}`,
    data,
  );
}

export async function publishInstagramBatch(
  id: string,
  data: ApiInstagramPublishBatchPublish,
): Promise<ApiInstagramPublishBatchResponse> {
  return api.post<ApiInstagramPublishBatchResponse>(
    `/instagram-publishing/batches/${id}/publish`,
    data,
  );
}

/** Every wat2do Instagram account with its follower history and newest posts, read daily. */
export async function getInstagramAccountStats(): Promise<ApiInstagramAccountStatsResponse[]> {
  return api.get<ApiInstagramAccountStatsResponse[]>("/instagram-publishing/accounts/");
}

export async function getInstagramSongs(): Promise<ApiInstagramSongResponse[]> {
  return api.get<ApiInstagramSongResponse[]>("/instagram-publishing/songs/");
}

export async function addInstagramSong(
  data: ApiInstagramSongCreate,
): Promise<ApiInstagramSongResponse> {
  return api.post<ApiInstagramSongResponse>("/instagram-publishing/songs/", data);
}

export async function deleteInstagramSong(id: string): Promise<void> {
  return api.delete<void>(`/instagram-publishing/songs/${id}`);
}

export interface FollowCandidateFilters {
  /** Every school when empty. */
  school: string;
  status: ApiFollowCandidateStatus;
  /** Only accounts that reached the status in the last N days; any time when null. */
  days: number | null;
  page: number;
  pageSize: number;
}

export type ApiFollowCandidateStatus = ApiPaginatedFollowCandidateResponse["items"][number]["status"];

/** Accounts a school account might follow: pending ones best scored first, the rest newest first. */
export async function getFollowCandidates({
  school,
  status,
  days,
  page,
  pageSize,
}: FollowCandidateFilters): Promise<ApiPaginatedFollowCandidateResponse> {
  const params = new URLSearchParams({ status, page: String(page), page_size: String(pageSize) });
  if (school) params.set("school", school);
  if (days) params.set("days", String(days));
  return api.get<ApiPaginatedFollowCandidateResponse>(
    `/instagram-publishing/follow-candidates/?${params.toString()}`,
  );
}

/** Every staged approval and rejection, sent together. */
export async function submitFollowDecisions(
  decisions: ApiFollowCandidateDecision[],
): Promise<ApiFollowCandidateDecisionsResponse> {
  return api.post<ApiFollowCandidateDecisionsResponse>(
    "/instagram-publishing/follow-candidates/decisions",
    { decisions },
  );
}

export interface AutomatedFollowFilters {
  /** Every school when empty. */
  school: string;
  /** The window's start and end instants, as ISO timestamps. */
  since: string;
  until: string;
  page: number;
  pageSize: number;
}

function automatedFollowParams({ school, since, until, page, pageSize }: AutomatedFollowFilters): string {
  const params = new URLSearchParams({ since, until, page: String(page), page_size: String(pageSize) });
  if (school) params.set("school", school);
  return params.toString();
}

/** Accounts the crawl or a club directory found that school accounts followed in the window, newest first. */
export async function getAutomatedFollows(filters: AutomatedFollowFilters): Promise<ApiPaginatedAutomatedFollowResponse> {
  return api.get<ApiPaginatedAutomatedFollowResponse>(
    `/instagram-publishing/follows/?${automatedFollowParams(filters)}`,
  );
}

/** Events added in the window that those accounts host, newest first. */
export async function getFollowedAccountEvents(
  filters: AutomatedFollowFilters,
): Promise<ApiPaginatedFollowedAccountEventResponse> {
  return api.get<ApiPaginatedFollowedAccountEventResponse>(
    `/instagram-publishing/follows/events?${automatedFollowParams(filters)}`,
  );
}

// ── Admin Clubs API ─────────────────────────────────────────

/** A club with the account that owns it: the one that created or claimed it. Only admins read owners. */
export type AdminClub = Club & Pick<ApiAdminClubResponse, "created_by" | "owner_email">;

/** One page of the club directory with each club's owner, for the admin clubs list. */
export async function getAdminClubs(options: {
  page: number;
  limit: number;
  search?: string;
  clubType?: string;
}) {
  const params = new URLSearchParams({ page: String(options.page), page_size: String(options.limit) });
  if (options.search) params.set("search", options.search);
  if (options.clubType) params.set("club_type", options.clubType);
  const response = await api.get<ApiPaginatedAdminClubsResponse>(`/clubs/admin?${params}`);
  return {
    ...response,
    items: response.items.map((club): AdminClub => ({
      ...normalizeClub(club),
      created_by: club.created_by,
      owner_email: club.owner_email,
    })),
  };
}

export type ClubClaim = components["schemas"]["ClubClaimResponse"];

export function getClubClaims(filters: AdminListFilters) {
  return getAdminPage<ClubClaim>("/clubs/claims", filters);
}

export type ClubSubmission = AdminClub & Pick<components["schemas"]["ClubSubmissionResponse"], "submitted_by_email">;

/** Clubs awaiting (or already through) admin review. */
export function getClubSubmissions(filters: AdminListFilters) {
  return getAdminPage<ClubSubmission>("/clubs/review", filters, "club_status");
}

export async function resolveClubReview(
  clubId: number,
  status: ClubStatus,
  rejectionReason?: string
): Promise<Club> {
  return api.post<Club>(`/clubs/${clubId}/review`, {
    status,
    rejection_reason: rejectionReason,
  });
}

export async function resolveClaim(
  claimId: string,
  status: "approved" | "rejected",
  rejectionReason?: string
): Promise<ClubClaim> {
  return api.patch<ClubClaim>(`/clubs/claims/${claimId}`, {
    status,
    rejection_reason: rejectionReason || null,
  });
}

// ── Poster Payouts API ─────────────────────────────────────────────

export type PosterPayoutStatus = ApiPayoutStatusUpdate["status"];
export type PosterPayoutFraudStatus =
  ApiPosterPayoutResponse["fraud_status"];
export type AdminPosterPayout = ApiPosterPayoutResponse;

export interface AdminPosterPayoutFilters {
  userId?: string;
  payoutStatus?: PosterPayoutStatus;
  payoutEmail?: string;
  periodFrom?: string;
  periodTo?: string;
  minAmountCents?: number;
  maxAmountCents?: number;
  fraudStatus?: PosterPayoutFraudStatus;
  page: number;
  pageSize: number;
}

export type AdminPosterPayoutDetail = ApiAdminPayoutDetail;

function addOptionalParam(
  params: URLSearchParams,
  name: string,
  value: string | number | undefined,
): void {
  if (value !== undefined && value !== "") {
    params.set(name, String(value));
  }
}

export async function getAdminPosterPayouts(
  filters: AdminPosterPayoutFilters,
): Promise<ApiPaginatedPosterPayoutResponse> {
  const params = new URLSearchParams({
    page: String(filters.page),
    page_size: String(filters.pageSize),
  });
  addOptionalParam(params, "user_id", filters.userId);
  addOptionalParam(params, "payout_status", filters.payoutStatus);
  addOptionalParam(params, "payout_email", filters.payoutEmail);
  addOptionalParam(params, "period_from", filters.periodFrom);
  addOptionalParam(params, "period_to", filters.periodTo);
  addOptionalParam(params, "min_amount_cents", filters.minAmountCents);
  addOptionalParam(params, "max_amount_cents", filters.maxAmountCents);
  addOptionalParam(params, "fraud_status", filters.fraudStatus);
  return api.get<ApiPaginatedPosterPayoutResponse>(`/payouts/admin?${params.toString()}`);
}

export async function getAdminPosterPayoutDetail(
  payoutId: string,
): Promise<AdminPosterPayoutDetail> {
  return api.get<AdminPosterPayoutDetail>(`/payouts/admin/${payoutId}`);
}

export async function transitionAdminPosterPayout(
  payoutId: string,
  status: PosterPayoutStatus,
  notes?: string,
): Promise<AdminPosterPayout> {
  return api.patch<AdminPosterPayout>(`/payouts/admin/${payoutId}/status`, {
    status,
    notes: notes?.trim() || null,
  });
}

export async function markAdminPosterPayoutsPaid(
  payoutIds: string[],
): Promise<AdminPosterPayout[]> {
  return api.post<AdminPosterPayout[]>("/payouts/admin/mark-paid", {
    payout_ids: payoutIds,
  });
}

export async function exportAdminPosterPayouts(
  payoutIds: string[],
): Promise<ApiPayoutCsvExportResponse> {
  return api.post<ApiPayoutCsvExportResponse>("/payouts/admin/export", {
    payout_ids: payoutIds,
  });
}

export type SponsorSubmission = components["schemas"]["SponsorSubmissionResponse"];

export function getSponsorSubmissions(page = 1, status = "", school = "", search = "") {
  const params = new URLSearchParams({ page: String(page), page_size: String(ADMIN_ITEMS_PER_PAGE) });
  if (status) params.set("submission_status", status);
  if (school) params.set("school", school);
  if (search) params.set("search", search);
  return api.get<components["schemas"]["PaginatedResponse_SponsorSubmissionResponse_"]>("/sponsor-submissions/?" + params);
}

export function reviewSponsorSubmission(id: string, status: "approved" | "rejected") {
  return api.patch<SponsorSubmission>("/sponsor-submissions/" + id, { status });
}

export type CompetitorPainPoint = components["schemas"]["CompetitorPainPointResponse"];

/** Empty values mean "all"; the page keeps them as plain strings for its selects. */
export interface CompetitorPainPointFilters {
  competitor: string;
  source: string;
  audience: string;
  status: string;
  search: string;
}

export function getCompetitorPainPoints(page: number, filters: CompetitorPainPointFilters) {
  const params = new URLSearchParams({ page: String(page), page_size: String(ADMIN_ITEMS_PER_PAGE) });
  if (filters.competitor) params.set("competitor", filters.competitor);
  if (filters.source) params.set("source", filters.source);
  if (filters.audience) params.set("audience", filters.audience);
  if (filters.status) params.set("pain_point_status", filters.status);
  if (filters.search) params.set("search", filters.search);
  return api.get<components["schemas"]["PaginatedResponse_CompetitorPainPointResponse_"]>("/competitor-pain-points/?" + params);
}

export type OutreachLead = components["schemas"]["OutreachLeadResponse"];
export type OutreachLeadUpdate = components["schemas"]["OutreachLeadUpdate"];

/** Empty values mean "all"; the page keeps them as plain strings for its selects. */
export type OutreachLeadSort = NonNullable<NonNullable<operations["list_leads_outreach_leads__get"]["parameters"]["query"]>["sort"]>;

export interface OutreachLeadFilters {
  sort: OutreachLeadSort;
  status: string;
  school: string;
  search: string;
}

export function getOutreachLeads(page: number, filters: OutreachLeadFilters) {
  const params = new URLSearchParams({ page: String(page), page_size: String(ADMIN_ITEMS_PER_PAGE) });
  params.set("sort", filters.sort);
  if (filters.status) params.set("lead_status", filters.status);
  if (filters.school) params.set("school", filters.school);
  if (filters.search) params.set("search", filters.search);
  return api.get<components["schemas"]["PaginatedResponse_OutreachLeadResponse_"]>("/outreach/leads/?" + params);
}

export function updateOutreachLead(id: string, update: OutreachLeadUpdate) {
  return api.patch<OutreachLead>("/outreach/leads/" + id, update);
}

export type AdminCampusPartner = components["schemas"]["AdminCampusPartnerResponse"];
export type CampusPartnerCreate = components["schemas"]["CampusPartnerCreate"];
export type CampusPartnerKind = CampusPartnerCreate["kind"];

/** Every campus partner, the most clubs onboarded first. */
export function getCampusPartners() {
  return api.get<AdminCampusPartner[]>("/campus-partners/");
}

export function createCampusPartner(partner: CampusPartnerCreate) {
  return api.post<AdminCampusPartner>("/campus-partners/", partner);
}

export function reviewCompetitorPainPoint(id: string, status: CompetitorPainPoint["status"]) {
  return api.patch<CompetitorPainPoint>("/competitor-pain-points/" + id, { status });
}

export type CompetitorPainPointReport = components["schemas"]["DailyReportResponse"];

export function getCompetitorPainPointReports(page: number) {
  const params = new URLSearchParams({ page: String(page), page_size: "7" });
  return api.get<components["schemas"]["PaginatedResponse_DailyReportResponse_"]>("/competitor-pain-points/reports?" + params);
}

export type PainPointFeature = components["schemas"]["PainPointFeatureResponse"];

/** The feature backlog, best score first; an empty status lists every feature. */
export function getPainPointFeatures(status: PainPointFeature["status"] | "") {
  const params = new URLSearchParams();
  if (status) params.set("feature_status", status);
  return api.get<PainPointFeature[]>("/competitor-pain-points/features?" + params);
}
