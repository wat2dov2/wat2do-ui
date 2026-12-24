import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { nonClubHostsQueryOptions } from "@/features/clubs/api/clubs.api";
import {
  clubsFirst,
  eventNonClubKind,
  nonClubKind,
  openNonClubHosts,
  type EventHostBadge,
  type NonClubHosts,
  type NonClubKind,
} from "@/features/clubs/lib/nonClubHosts";
import { resolveSchool } from "@/shared/constants/schools";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

const NONE_YET: NonClubHosts = { campus: new Set(), studentGov: new Set(), preview: [] };

/**
 * `school`'s hosts that are not student clubs: for everyone once its campus
 * events are open (`openNonClubHosts`), and until then for the reader trying
 * them out (`/users/me` `campus_events`), empty until they load. Null for every
 * other reader, who sees every host as a club.
 */
export function useNonClubHosts(school: string | null | undefined): NonClubHosts | null {
  const { campusEvents, userId } = useAuthState();
  const { schoolBySlug } = useSchoolDirectory();
  const open = school ? openNonClubHosts(schoolBySlug.get(resolveSchool(school))) : null;
  const previewing = campusEvents && userId !== null && Boolean(school);
  const { data } = useQuery({
    ...nonClubHostsQueryOptions(resolveSchool(school), userId ?? ""),
    enabled: previewing,
  });
  if (!previewing) return open;
  return data ?? open ?? NONE_YET;
}

/** Whether the campus runs club `clubId` of `school`, as the reader may see it (`useNonClubHosts`). */
export function useIsCampusClub(clubId: number | null | undefined, school: string | null | undefined): boolean {
  return nonClubKind(clubId, useNonClubHosts(school)) === "campus";
}

/**
 * Who `event`'s badge names, and why no club runs the event (null when one
 * does), as the reader may see it. A host with no page yet is named with no
 * link to one.
 */
export function useEventHosts(event: EventHostBadge & { school?: string | null }): { hosts: EventHostBadge; nonClub: NonClubKind | null } {
  const nonClubs = useNonClubHosts(event.school);
  const hosts = clubsFirst(event, nonClubs);
  const hasNoPage = nonClubs?.preview.some(club => club.id === hosts.club_id) ?? false;
  return { hosts: hasNoPage ? { ...hosts, club_id: null } : hosts, nonClub: eventNonClubKind(event, nonClubs) };
}
