import type { SchoolSummary } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import type { Club, Event, EventHostScope } from "@/shared/types";

/**
 * A school's hosts that are not student clubs, by club id. A student union
 * counts as a club (Tony, 2026-12-29).
 */
export interface NonClubHosts {
  /** Offices, athletics and the like, which the campus runs (`clubs.organizer_kind`). */
  campus: ReadonlySet<number>;
  /** The hosts no public list or page has yet, with their events counted; `campus` has their ids too. */
  preview: readonly Club[];
}

/** Each school's hosts as sets, kept by what the directory names, so every reader of one school shares them. */
const openHosts = new WeakMap<object, NonClubHosts>();

/**
 * `school`'s hosts that are not student clubs, which the school directory names
 * once its campus events are open to everyone (`schools.campus_events_open`);
 * null until then.
 */
export function openNonClubHosts(school: SchoolSummary | null | undefined): NonClubHosts | null {
  const named = school?.non_club_hosts;
  if (!named) return null;
  const known = openHosts.get(named);
  if (known) return known;
  const hosts: NonClubHosts = { campus: new Set(named.campus), preview: [] };
  openHosts.set(named, hosts);
  return hosts;
}

/** Who hosts an event: the club that lists it and the clubs that run it with it. */
export type EventHosts = Pick<Event, "club_id" | "cohosts">;

/**
 * Whether the campus runs club `clubId`, as `nonClubs` (`useNonClubHosts`)
 * says; never while the reader sees every host as a club (`nonClubs` null).
 */
export function isCampusHost(clubId: number | null | undefined, nonClubs: NonClubHosts | null): boolean {
  return clubId != null && nonClubs !== null && nonClubs.campus.has(clubId);
}

/**
 * Whether `event` is the campus's own: the campus runs every host. One a club
 * runs, alone or with the campus, is the club's. Its organizations alone
 * decide, whatever brought it in, Instagram, a directory or a department's
 * calendar (Tony, 2026-12-23).
 */
export function isCampusEvent(event: EventHosts, nonClubs: NonClubHosts | null): boolean {
  return isCampusHost(event.club_id, nonClubs) && (event.cohosts ?? []).every(club => isCampusHost(club.id, nonClubs));
}

/** Whether the host choice `scope` lists what the campus runs (`byCampus`) or what a club does. */
function isListedIn(scope: EventHostScope, byCampus: boolean): boolean {
  return scope === "all" || byCampus === (scope === "institutional");
}

/**
 * Whether the reader's host choice lists `event`. An event a club runs with
 * the institution is the club's, and while the reader sees every host as a
 * club (`nonClubs` null) every event is listed. Varsity games are the
 * institution's, unless `varsity_games_with_clubs`
 * (`controlbox/event_discovery.json`) lists them with the clubs' too.
 */
export function isInHostScope(
  event: EventHosts & Partial<Pick<Event, "sports_game">>,
  scope: EventHostScope,
  nonClubs: NonClubHosts | null,
  gamesWithClubs: boolean = controlBox.eventDiscovery.varsityGamesWithClubs,
): boolean {
  if (nonClubs === null || (gamesWithClubs && scope === "clubs" && event.sports_game === true)) return true;
  return isListedIn(scope, isCampusEvent(event, nonClubs));
}

/**
 * The host choice the events page applies and shows for the reader's own,
 * `chosen`. The varsity games chip (`varsityGames`) asks for the institution's
 * games, which Clubs only leaves out, so while it is on a reader on Clubs only
 * is on Clubs and university (Tony, 2026-12-27). It is never stored: their own
 * choice is back once the chip goes off.
 */
export function resolveHostScope(
  chosen: EventHostScope,
  varsityGames: boolean,
  gamesWithClubs: boolean = controlBox.eventDiscovery.varsityGamesWithClubs,
): EventHostScope {
  return varsityGames && chosen === "clubs" && !gamesWithClubs ? "all" : chosen;
}

/** The events a reader who chose nothing is shown (Clubs only): what a page's numbers and previews count. */
export function defaultHostEvents<T extends EventHosts & Partial<Pick<Event, "sports_game">>>(events: readonly T[], nonClubs: NonClubHosts | null): T[] {
  return events.filter(event => isInHostScope(event, "clubs", nonClubs));
}

/** Whether the reader's host choice lists club `clubId` in the clubs directory, by the same rule as its events. */
export function isClubInHostScope(clubId: number, scope: EventHostScope, nonClubs: NonClubHosts | null): boolean {
  return nonClubs === null || isListedIn(scope, isCampusHost(clubId, nonClubs));
}

/** The clubs a school's directory lists for the reader's host choice, the ones only they can see yet included. */
export function clubsInHostScope(clubs: readonly Club[], scope: EventHostScope, nonClubs: NonClubHosts | null): Club[] {
  return [...clubs, ...(nonClubs?.preview ?? [])].filter(club => isClubInHostScope(club.id, scope, nonClubs));
}

/** The parts of an event its host badge shows. */
export type EventHostBadge = EventHosts & Pick<Event, "club" | "club_logo_url" | "verified">;

/**
 * An event's hosts as its badge names them: as listed, except that a club goes
 * before the campus when they run the event together (Tony, 2026-12-23).
 */
export function clubsFirst(event: EventHostBadge, nonClubs: NonClubHosts | null): EventHostBadge {
  const cohosts = event.cohosts ?? [];
  const lead = cohosts.find(club => !isCampusHost(club.id, nonClubs));
  if (!lead || event.club_id == null || !isCampusHost(event.club_id, nonClubs)) return event;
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
