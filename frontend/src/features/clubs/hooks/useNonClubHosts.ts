import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { nonClubHostsQueryOptions } from "@/features/clubs/api/clubs.api";
import {
  clubsFirst,
  eventNonClubKind,
  nonClubKind,
  type EventHostBadge,
  type NonClubHosts,
  type NonClubKind,
} from "@/features/clubs/lib/nonClubHosts";
import { resolveSchool } from "@/shared/constants/schools";

const NONE_YET: NonClubHosts = { campus: new Set(), studentGov: new Set() };

/**
 * `school`'s hosts that are not student clubs, while the reader tries campus
 * events out (`/users/me` `campus_events`), empty until they load; null for
 * every other reader, signed out included, who sees every host as a club.
 */
export function useNonClubHosts(school: string | null | undefined): NonClubHosts | null {
  const { campusEvents, userId } = useAuthState();
  const previewing = campusEvents && userId !== null && Boolean(school);
  const { data } = useQuery({
    ...nonClubHostsQueryOptions(resolveSchool(school), userId ?? ""),
    enabled: previewing,
  });
  if (!previewing) return null;
  return data ?? NONE_YET;
}

/** Whether the campus runs club `clubId` of `school`, as the reader may see it (`useNonClubHosts`). */
export function useIsCampusClub(clubId: number | null | undefined, school: string | null | undefined): boolean {
  return nonClubKind(clubId, useNonClubHosts(school)) === "campus";
}

/** Who `event`'s badge names, and why no club runs the event (null when one does), as the reader may see it. */
export function useEventHosts(event: EventHostBadge & { school?: string | null }): { hosts: EventHostBadge; nonClub: NonClubKind | null } {
  const nonClubs = useNonClubHosts(event.school);
  return { hosts: clubsFirst(event, nonClubs), nonClub: eventNonClubKind(event, nonClubs) };
}
