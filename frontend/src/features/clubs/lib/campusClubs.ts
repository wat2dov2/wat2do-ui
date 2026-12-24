import type { Event } from "@/shared/types";

/** Who hosts an event: the club that lists it and the clubs that run it with it, or the office whose calendar has it. */
export type EventHosts = Pick<Event, "club_id" | "cohosts" | "campus_calendar">;

/**
 * Whether the campus runs club `clubId`, as `campusClubIds` (the school's
 * campus clubs, `useCampusClubIds`) says; never while the reader sees every
 * club as a club (null).
 */
export function isCampusClub(clubId: number | null | undefined, campusClubIds: ReadonlySet<number> | null): boolean {
  return clubId != null && campusClubIds !== null && campusClubIds.has(clubId);
}

/**
 * Whether `event` is the campus's own: an office's calendar has it, or the
 * campus runs its host and no club runs it too. An event a club and the campus run together is the club's
 * (Tony, 2026-12-23).
 */
export function isCampusEvent(event: EventHosts, campusClubIds: ReadonlySet<number> | null): boolean {
  if (event.campus_calendar) return campusClubIds !== null;
  return isCampusClub(event.club_id, campusClubIds) && (event.cohosts ?? []).every(club => isCampusClub(club.id, campusClubIds));
}

/** The parts of an event its host badge shows. */
export type EventHostBadge = EventHosts & Pick<Event, "club" | "club_logo_url" | "verified">;

/**
 * An event's hosts as its badge names them: as listed, except that a club goes
 * before the campus when both run the event (Tony, 2026-12-23).
 */
export function clubsFirst(event: EventHostBadge, campusClubIds: ReadonlySet<number> | null): EventHostBadge {
  const cohosts = event.cohosts ?? [];
  const lead = cohosts.find(club => !isCampusClub(club.id, campusClubIds));
  if (!lead || event.club_id == null || !isCampusClub(event.club_id, campusClubIds)) return event;
  return {
    club_id: lead.id,
    club: lead.club_name,
    club_logo_url: lead.logo_url,
    verified: false,
    cohosts: [
      { id: event.club_id, club_name: event.club ?? "", logo_url: event.club_logo_url },
      ...cohosts.filter(club => club !== lead),
    ],
  };
}
