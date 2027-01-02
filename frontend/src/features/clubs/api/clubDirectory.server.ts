import { readDiscoverySnapshot } from "@/shared/services/discoveryCache.server";
import { collectPaginatedPages } from "@/shared/lib/pagination";
import type { ApiClubResponse, ApiPaginatedClubsResponse } from "@/shared/generated";
import { controlBox } from "@/shared/config/controlBox";
import { resolveSchool } from "@/shared/constants/schools";
import { fetchServerSnapshot, getServerApiBaseUrl } from "@/shared/services/serverApi";
import { normalizeClub } from "@/features/clubs/api/clubService";
import { isClubInHostScope, openNonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { getSchoolDirectoryOrNone } from "@/shared/api/schools.server";
import type { PaginatedClubsResponse } from "@/features/clubs/api/clubs.api";
import type { Club } from "@/shared/types";

/**
 * Public club detail shared by the page's status check (proxy.ts), route
 * metadata, initial HTML, and hydration; null when the club has no public page:
 * it does not exist, or it is not approved.
 */
export async function getClubDetailSnapshot(
  clubId: number,
): Promise<Club | null> {
  const response = await fetchServerSnapshot(
    `${getServerApiBaseUrl()}/clubs/${encodeURIComponent(String(clubId))}`,
    { cache: "no-store" },
  );

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `Club detail request failed with status ${response.status}`,
    );
  }

  const club = normalizeClub(
    (await response.json()) as ApiClubResponse,
  );
  return club.status === "approved" ? club : null;
}

export async function buildClubDirectorySnapshot(
  school: string,
): Promise<PaginatedClubsResponse> {
  const resolvedSchool = resolveSchool(school);
  return collectPaginatedPages((page) => fetchClubDirectoryPage(resolvedSchool, page));
}

async function fetchClubDirectoryPage(
  school: string,
  page: number,
): Promise<PaginatedClubsResponse> {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(controlBox.clubManagement.directoryPageSize),
    school,
  });
  const response = await fetchServerSnapshot(
    `${getServerApiBaseUrl()}/clubs/?${params.toString()}`,
    {
      cache: "no-store",
    },
  );

  if (!response.ok) {
    throw new Error(
      `Club directory request failed with status ${response.status}`,
    );
  }

  const directory = (await response.json()) as ApiPaginatedClubsResponse;
  return {
    ...directory,
    items: directory.items.map(normalizeClub),
  };
}

export async function getClubDirectorySnapshot(school: string) {
  const slug = resolveSchool(school);
  return readDiscoverySnapshot(slug, "clubs", () => buildClubDirectorySnapshot(slug));
}

/** The clubs of `school`'s directory its clubs page lists to a reader who chose nothing: none of the school's other hosts. */
export async function getDefaultListClubs(school: string): Promise<Club[]> {
  const [directory, schools] = await Promise.all([getClubDirectorySnapshot(school), getSchoolDirectoryOrNone()]);
  const nonClubs = openNonClubHosts(schools.find((record) => record.slug === resolveSchool(school)));
  return directory.items.filter((club) => isClubInHostScope(club.id, "clubs", nonClubs));
}
