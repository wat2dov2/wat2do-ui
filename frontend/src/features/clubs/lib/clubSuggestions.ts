import { sortClubsByEvents } from "@/features/clubs/api/clubService";
import { soonestEvents } from "@/features/events/lib/eventHighlights";
import type { Club, Event } from "@/shared/types";
import { eventHostClubIds } from "@/shared/utils/event";
import { findable, type Findable } from "@/shared/utils/searchSuggestions";

/** The clubs in the directory's order, found by their names and Instagram handles. */
export function findableClubs(clubs: Club[]): Findable<Club>[] {
  return sortClubsByEvents(clubs).map((club) => findable(club, club.club_name, [club.ig]));
}

/**
 * The clubs that host events still to come, the most first and equal ones in
 * the order given. Counted from the school's events, since a club's own
 * `event_count` is of every event it ever listed.
 */
export function clubsByUpcomingEvents(clubs: readonly Club[], events: readonly Event[], nowMs: number): Club[] {
  const upcoming = new Map<number, number>();
  for (const { event } of soonestEvents(events, nowMs)) {
    for (const clubId of eventHostClubIds(event)) upcoming.set(clubId, (upcoming.get(clubId) ?? 0) + 1);
  }
  const count = (club: Club) => upcoming.get(club.id) ?? 0;
  return clubs.filter((club) => count(club) > 0).sort((a, b) => count(b) - count(a));
}
