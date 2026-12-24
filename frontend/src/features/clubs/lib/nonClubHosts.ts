import type { Club, Event, EventHostScope } from "@/shared/types";

/** Why a host is not a student club (`clubs.organizer_kind`): the campus runs it, or it is the student union. */
export type NonClubKind = "campus" | "student_gov";

/** A school's hosts that are not student clubs, by club id. */
export interface NonClubHosts {
  /** Offices, athletics and the like, which the campus runs. */
  campus: ReadonlySet<number>;
  /** The school's student unions, graduate and college ones included. */
  studentGov: ReadonlySet<number>;
  /** The hosts no public list or page has yet, with their events counted; `campus` has their ids too. */
  preview: readonly Club[];
}

/** Who hosts an event: the club that lists it and the clubs that run it with it. */
export type EventHosts = Pick<Event, "club_id" | "cohosts">;

/**
 * Why club `clubId` is not a student club, as `nonClubs` (`useNonClubHosts`)
 * says; null for a club, and for every host while the reader sees them all as
 * clubs (`nonClubs` null).
 */
export function nonClubKind(clubId: number | null | undefined, nonClubs: NonClubHosts | null): NonClubKind | null {
  if (clubId == null || nonClubs === null) return null;
  if (nonClubs.campus.has(clubId)) return "campus";
  return nonClubs.studentGov.has(clubId) ? "student_gov" : null;
}

/**
 * Why no club runs `event`: neither its host nor any cohost is a student club.
 * The kind is its host's. Null when a club runs it, alone or with the campus or
 * the union: then it is the club's. Its organizations alone decide, whatever
 * brought it in, Instagram, a directory or a department's calendar (Tony,
 * 2026-12-23).
 */
export function eventNonClubKind(event: EventHosts, nonClubs: NonClubHosts | null): NonClubKind | null {
  const clubRunsItToo = (event.cohosts ?? []).some(club => nonClubKind(club.id, nonClubs) === null);
  return clubRunsItToo ? null : nonClubKind(event.club_id, nonClubs);
}

/** Whether `event` is the campus's own: the campus runs every host. */
export function isCampusEvent(event: EventHosts, nonClubs: NonClubHosts | null): boolean {
  return eventNonClubKind(event, nonClubs) === "campus" &&
    (event.cohosts ?? []).every(club => nonClubKind(club.id, nonClubs) === "campus");
}

/** Whether the host choice `scope` lists what a club (`kind` null) or the institution runs. */
function isKindInScope(kind: NonClubKind | null, scope: EventHostScope): boolean {
  return scope === "all" || (kind === null) === (scope === "clubs");
}

/**
 * Whether the reader's host choice lists `event`. An event a club runs with
 * the institution is the club's, and while the reader sees every host as a
 * club (`nonClubs` null) every event is listed.
 */
export function isInHostScope(event: EventHosts, scope: EventHostScope, nonClubs: NonClubHosts | null): boolean {
  return nonClubs === null || isKindInScope(eventNonClubKind(event, nonClubs), scope);
}

/** Whether the reader's host choice lists club `clubId` in the clubs directory, by the same rule as its events. */
export function isClubInHostScope(clubId: number, scope: EventHostScope, nonClubs: NonClubHosts | null): boolean {
  return nonClubs === null || isKindInScope(nonClubKind(clubId, nonClubs), scope);
}

/** The parts of an event its host badge shows. */
export type EventHostBadge = EventHosts & Pick<Event, "club" | "club_logo_url" | "verified">;

/**
 * An event's hosts as its badge names them: as listed, except that a club goes
 * before the campus or the union when they run the event together (Tony,
 * 2026-12-23).
 */
export function clubsFirst(event: EventHostBadge, nonClubs: NonClubHosts | null): EventHostBadge {
  const cohosts = event.cohosts ?? [];
  const lead = cohosts.find(club => nonClubKind(club.id, nonClubs) === null);
  if (!lead || event.club_id == null || nonClubKind(event.club_id, nonClubs) === null) return event;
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
