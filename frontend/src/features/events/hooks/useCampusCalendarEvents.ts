import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { nonClubHostsQueryOptions } from "@/features/clubs/api/clubs.api";
import { campusCalendarQueryOptions } from "@/features/events/api/events.api";
import { resolveSchool } from "@/shared/constants/schools";
import type { Event } from "@/shared/types";

const NO_EVENTS: Event[] = [];

/**
 * The events still to come on `school`'s department calendars, while the
 * reader tries campus events out (`/users/me` `campus_events`); none for
 * every other reader, whom the API answers as if it had no such list. They
 * wait for the school's hosts (`useNonClubHosts`), without which an office's
 * event would pass for a club's.
 */
export function useCampusCalendarEvents(school: string): Event[] {
  const { campusEvents, userId } = useAuthState();
  const previewing = campusEvents && userId !== null;
  const { data } = useQuery({ ...campusCalendarQueryOptions(school, userId ?? ""), enabled: previewing });
  const { isSuccess: hostsKnown } = useQuery({ ...nonClubHostsQueryOptions(resolveSchool(school), userId ?? ""), enabled: previewing });
  return (previewing && hostsKnown && data) || NO_EVENTS;
}
