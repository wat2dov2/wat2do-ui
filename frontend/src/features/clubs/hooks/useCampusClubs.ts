import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { campusClubsQueryOptions } from "@/features/clubs/api/clubs.api";
import { clubsFirst, isCampusClub, isCampusEvent, type EventHostBadge } from "@/features/clubs/lib/campusClubs";
import { resolveSchool } from "@/shared/constants/schools";

const NO_CLUBS: ReadonlySet<number> = new Set();

/**
 * The clubs `school`'s campus runs, by id, while the reader tries campus
 * events out (`/users/me` `campus_events`), empty until they load; null for
 * every other reader, signed out included, who sees every club as a club.
 */
export function useCampusClubIds(school: string | null | undefined): ReadonlySet<number> | null {
  const { campusEvents, userId } = useAuthState();
  const previewing = campusEvents && userId !== null && Boolean(school);
  const { data } = useQuery({
    ...campusClubsQueryOptions(resolveSchool(school), userId ?? ""),
    enabled: previewing,
  });
  if (!previewing) return null;
  return data ?? NO_CLUBS;
}

/** Whether the campus runs club `clubId` of `school`, as the reader may see it (`useCampusClubIds`). */
export function useIsCampusClub(clubId: number | null | undefined, school: string | null | undefined): boolean {
  const campusClubIds = useCampusClubIds(school);
  return isCampusClub(clubId, campusClubIds);
}

/** Who `event`'s badge names, and whether the event is the campus's own, as the reader may see it. */
export function useEventHosts(event: EventHostBadge & { school?: string | null }): { hosts: EventHostBadge; campusEvent: boolean } {
  const campusClubIds = useCampusClubIds(event.school);
  return { hosts: clubsFirst(event, campusClubIds), campusEvent: isCampusEvent(event, campusClubIds) };
}
