import { useQuery } from "@tanstack/react-query";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { campusCalendarQueryOptions } from "@/features/events/api/events.api";
import type { Event } from "@/shared/types";

const NO_EVENTS: Event[] = [];

/**
 * The events still to come on `school`'s department calendars, while the
 * reader tries campus events out (`/users/me` `campus_events`); none for
 * every other reader, whom the API answers as if it had no such list.
 */
export function useCampusCalendarEvents(school: string): Event[] {
  const { campusEvents, userId } = useAuthState();
  const { data } = useQuery({
    ...campusCalendarQueryOptions(school, userId ?? ""),
    enabled: campusEvents && userId !== null,
  });
  return (campusEvents && data) || NO_EVENTS;
}
