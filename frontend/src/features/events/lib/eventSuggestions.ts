import { isInHostScope, type NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { soonestEvents } from "@/features/events/lib/eventHighlights";
import type { Event, EventHostScope } from "@/shared/types";
import { findable, type Findable } from "@/shared/utils/searchSuggestions";

/** The events still on that the reader's host choice lists, soonest first, found by their titles and the clubs they are by. */
export function findableEvents(events: readonly Event[], nowMs: number, scope: EventHostScope, nonClubs: NonClubHosts | null): Findable<Event>[] {
  return soonestEvents(events, nowMs)
    .filter(({ event }) => isInHostScope(event, scope, nonClubs))
    .map(({ event }) => findable(event, event.title, [
      event.club, event.ig_handle, event.club_ig, ...(event.cohosts ?? []).flatMap((club) => [club.club_name, club.ig]),
    ]));
}
