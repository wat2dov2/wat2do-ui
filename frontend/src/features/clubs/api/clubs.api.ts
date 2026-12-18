/**
 * Clubs API
 * All clubs come from the backend. No mock/static data.
 */

import type { Club } from "@/shared/types";
import type {
  ApiCampusClubs,
  ApiCampusPartnerReportResponse,
  ApiCampusPartnerResponse,
  ApiClubClaimLinkResponse,
  ApiClubExistsResponse,
  ApiClubResponse,
  ApiPaginatedClubsResponse,
} from "@/shared/generated";
import { api, isApiError } from "@/shared/services/apiClient";
import { normalizeClub } from "@/features/clubs/api/clubService";
import { getSessionEmail } from "@/features/auth/api/auth.api";
import { queryOptions } from "@tanstack/react-query";
import { queryKeys } from "@/shared/lib/queryKeys";
import { resolveSchool } from "@/shared/constants/schools";
import { fetchDiscoverySnapshot, preserveDiscoveryGeneration, type DiscoverySnapshotMetadata } from "@/shared/api/discovery.api";

export function clubDirectoryQueryOptions(school: string | null | undefined) {
  const resolvedSchool = resolveSchool(school);
  return queryOptions({
    queryKey: queryKeys.clubs.allForSchool(resolvedSchool),
    queryFn: () => fetchDiscoverySnapshot<PaginatedClubsResponse>(resolvedSchool, "clubs"),
    structuralSharing: preserveDiscoveryGeneration,
    retry: false,
  });
}

export type PaginatedClubsResponse = Omit<ApiPaginatedClubsResponse, "items"> & DiscoverySnapshotMetadata & {
  items: Club[];
};

/**
 * The clubs `school`'s campus runs, by id. The API tells only the accounts
 * trying campus events out (`/users/me` `campus_events`), so only they ask.
 */
export function campusClubsQueryOptions(school: string, userId: string) {
  return queryOptions({
    queryKey: queryKeys.clubs.campus(school, userId),
    queryFn: async (): Promise<ReadonlySet<number>> => {
      const { club_ids } = await api.get<ApiCampusClubs>(`/clubs/campus?school=${encodeURIComponent(school)}`);
      return new Set(club_ids);
    },
  });
}

export async function getMyClubs(): Promise<Club[]> {
  const rawOrgs = await api.get<ApiClubResponse[]>("/clubs/mine");
  return rawOrgs.map(normalizeClub);
}

export async function getClubById(
  clubId: number,
): Promise<Club> {
  const raw = await api.get<ApiClubResponse>(
    `/clubs/${clubId}`,
  );
  return normalizeClub(raw);
}

type ClubCreateInput = Pick<
  Club,
  | "club_name"
  | "categories"
  | "club_page"
  | "ig"
  | "discord"
  | "club_type"
  | "logo_url"
  | "school"
>;

/** How a club is saved: `allowSimilarName` once the sender said it is not the similarly named club a 409 named. */
export interface ClubSaveOptions {
  allowSimilarName: boolean;
}

/** Submits a club as the signed-in account, which hears back when it is reviewed. */
export async function createClubAPI(
  clubData: ClubCreateInput,
  { allowSimilarName }: ClubSaveOptions = { allowSimilarName: false },
): Promise<Club> {
  const raw = await api.post<ApiClubResponse>("/clubs/", {
    ...clubData,
    submitted_by_email: getSessionEmail(),
    allow_similar_name: allowSimilarName,
  });
  return normalizeClub(raw);
}

/**
 * The club a create or edit was refused for: the school already lists it, with that Instagram account,
 * that name, or (`matched` "similar_name", which the sender may answer is a different club) a name like it.
 */
export function existingClubFromError(error: unknown): ApiClubExistsResponse | null {
  if (!isApiError(error) || error.status !== 409) return null;
  const body = error.body as Partial<ApiClubExistsResponse> | null;
  return typeof body?.club_id === "number" ? (body as ApiClubExistsResponse) : null;
}

export async function updateClubAPI(
  club: Club,
  updates: Partial<Omit<Club, "id">>,
): Promise<Club> {
  const updated = await api.patch<ApiClubResponse>(`/clubs/${club.id}`, updates);
  return normalizeClub(updated);
}

export async function deleteClubAPI(clubId: number): Promise<void> {
  await api.delete(`/clubs/${clubId}`);
}

// --- Backend-synced saved/followed clubs ---

export async function fetchSavedClubIdsFromBackend(): Promise<number[]> {
  return api.get<number[]>("/saved-clubs/");
}

export async function saveClubToBackend(clubId: number): Promise<void> {
  await api.put<void>(`/saved-clubs/${clubId}`);
}

export async function unsaveClubToBackend(clubId: number): Promise<void> {
  await api.delete(`/saved-clubs/${clubId}`);
}

/** The club an outreach email's claim link hands over, while nobody manages it. */
export type ClubClaimLink = ApiClubClaimLinkResponse;

export function claimLinkQueryOptions(token: string) {
  return queryOptions({
    queryKey: queryKeys.clubs.claimLink(token),
    queryFn: () => api.get<ClubClaimLink>(`/clubs/claim-links/${token}`),
    retry: false,
  });
}

/** A school's campus partner, whose co-branded page shares the school's clubs with every club. */
export type CampusPartner = ApiCampusPartnerResponse;

export function campusPartnerQueryOptions(school: string, slug: string) {
  return queryOptions({
    queryKey: queryKeys.campusPartners.page(school, slug),
    queryFn: () => api.get<CampusPartner>(`/campus-partners/${encodeURIComponent(school)}/${encodeURIComponent(slug)}`),
    retry: false,
  });
}

/** One month of a campus partner's clubs, read with the partner's report link. */
export type CampusPartnerReport = ApiCampusPartnerReportResponse;

/** `month` (`YYYY-MM`) defaults to the school's current month. */
export function campusPartnerReportQueryOptions(token: string, month: string | null) {
  return queryOptions({
    queryKey: queryKeys.campusPartners.report(token, month),
    queryFn: () => api.get<CampusPartnerReport>(
      `/campus-partner-reports/${encodeURIComponent(token)}${month ? `?month=${month}` : ""}`,
    ),
    retry: false,
  });
}

/** Makes the signed-in user the owner of the club the claim link hands over. */
export async function acceptClaimLink(token: string): Promise<ClubClaimLink> {
  return api.post<ClubClaimLink>(`/clubs/claim-links/${token}/accept`);
}
