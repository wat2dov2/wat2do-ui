import { API_SEARCH_MAX_LENGTH, PLAIN_API_TERM } from "@/shared/lib/apiSearch";
import { collectPaginatedPages } from "@/shared/lib/pagination";
import type {
  ApiPaginatedPositionResponse,
  ApiPositionCreate,
  ApiPositionStatsResponse,
  ApiPositionSubmissionResponse,
} from "@/shared/generated";
import type { Position, PositionType } from "@/shared/types";
import { normalizePosition } from "@/features/positions/api/positionService";
import { controlBox } from "@/shared/config/controlBox";
import { api } from "@/shared/services/apiClient";
import { getSessionEmail } from "@/features/auth/api/auth.api";
import { queryOptions } from "@tanstack/react-query";
import { fetchDiscoverySnapshot, preserveDiscoveryGeneration, type DiscoverySnapshotMetadata } from "@/shared/api/discovery.api";
import { resolveSchool } from "@/shared/constants/schools";
import { queryKeys } from "@/shared/lib/queryKeys";
export { parsePositionImage } from "@/shared/services/uploadService";
export const POSITION_TYPES: PositionType[] = ["executive", "committee", "volunteer", "staff", "internship", "general"];

/** Sends a position as the signed-in account: published at once for the club's own team, else reviewed. */
export function submitPosition(data: ApiPositionCreate): Promise<ApiPositionSubmissionResponse> {
  return api.post<ApiPositionSubmissionResponse>("/position-submissions/", { position_data: data, submitted_by_email: getSessionEmail() });
}

export type PaginatedPositionsResponse = Omit<ApiPaginatedPositionResponse, "items"> & DiscoverySnapshotMetadata & {
  items: Position[];
};

interface PositionListOptions {
  page: number;
  school?: string;
  clubId?: number;
  pageSize?: number;
  search?: string;
  positionType?: PositionType;
  includeClosed?: boolean;
  sortOrder?: "asc" | "desc";
}

export async function getPositionsPage(
  options: PositionListOptions,
): Promise<PaginatedPositionsResponse> {
  const params = new URLSearchParams({
    page: String(options.page),
    page_size: String(options.pageSize ?? controlBox.eventDiscovery.serverFeedPageSize),
  });
  if (options.sortOrder) params.set("sort_order", options.sortOrder);
  if (options.school) params.set("school", options.school);
  if (options.search) params.set("search", options.search);
  if (options.positionType) params.set("position_type", options.positionType);
  if (options.includeClosed) params.set("include_closed", "true");
  if (options.clubId != null) {
    params.set("club_id", String(options.clubId));
  }

  const query = params.toString();
  const response = await api.get<ApiPaginatedPositionResponse>(
    `/positions/${query ? `?${query}` : ""}`,
  );
  return {
    ...response,
    items: response.items.map(normalizePosition),
  };
}

export async function getClubPositions(
  clubId: number,
  school: string,
): Promise<Position[]> {
  const directory = await collectPaginatedPages((page) =>
    getPositionsPage({ clubId, school, page }),
  );
  return directory.items;
}

/** A school's open positions, the same snapshot the positions page renders. */
export function positionDirectoryQueryOptions(school: string) {
  const resolvedSchool = resolveSchool(school);
  return queryOptions({
    queryKey: queryKeys.positions.allForSchool(resolvedSchool),
    queryFn: () => fetchDiscoverySnapshot<PaginatedPositionsResponse>(resolvedSchool, "positions"),
    structuralSharing: preserveDiscoveryGeneration,
    retry: false,
  });
}

/**
 * What the snapshot leaves out: a school's closed positions, latest deadline first.
 * The API has no filter for them alone, so the open ones come along, and the
 * site's own filters (`filterPositions`) run over the result as over the snapshot.
 * The role type and search narrow the read; a search the API would match
 * differently (it drops punctuation) stays with the site.
 */
export function pastPositionsQueryOptions(school: string, query: { search: string; positionType: PositionType | "all" }) {
  const resolvedSchool = resolveSchool(school);
  // A prefix of the search keeps every position the whole search matches.
  const search = query.search.trim().slice(0, API_SEARCH_MAX_LENGTH).trim();
  const filters = {
    ...(PLAIN_API_TERM.test(search) ? { search } : {}),
    ...(query.positionType === "all" ? {} : { positionType: query.positionType }),
  };
  return queryOptions({
    queryKey: queryKeys.positions.past(resolvedSchool, filters),
    queryFn: async () => {
      const directory = await collectPaginatedPages((page) =>
        getPositionsPage({ ...filters, school: resolvedSchool, includeClosed: true, sortOrder: "desc", page }),
      );
      return directory.items;
    },
  });
}

export function fetchPositionStats(school: string): Promise<Record<string, ApiPositionStatsResponse>> {
  return api.get(`/positions/stats?${new URLSearchParams({ school })}`);
}

/** The ids of the positions the user saved, latest save first. */
export function fetchSavedPositionIds(): Promise<number[]> {
  return api.get<number[]>("/saved-positions/");
}

export async function savePosition(positionId: number): Promise<void> {
  await api.put(`/saved-positions/${positionId}`);
}

export async function unsavePosition(positionId: number): Promise<void> {
  await api.delete(`/saved-positions/${positionId}`);
}
