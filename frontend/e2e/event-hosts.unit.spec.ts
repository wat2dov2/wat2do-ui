import { expect, test } from "@playwright/test";
import { clubsFirst, defaultHostEvents, eventNonClubKind, isCampusEvent, isClubInHostScope, isInHostScope, openNonClubHosts, resolveHostScope, type NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import type { SchoolSummary } from "../src/shared/api/schools.api";
import { clubsHostEvent, eventHostClubIds } from "../src/shared/utils/event";

const cohost = (id: number) => ({ id, club_name: `Club ${id}`, logo_url: null });

test("an event's hosts are its own club, then its cohosts", () => {
  expect(eventHostClubIds({ club_id: 1, cohosts: [cohost(2), cohost(3)] })).toEqual([1, 2, 3]);
  expect(eventHostClubIds({ club_id: 1 })).toEqual([1]);
  // A cohosted event whose own club was removed is still hosted by its cohosts.
  expect(eventHostClubIds({ club_id: null, cohosts: [cohost(2)] })).toEqual([2]);
  expect(eventHostClubIds({ club_id: null })).toEqual([]);
});

test("Going is off for the team of the event's club or a cohost, and for no one else", () => {
  const event = { club_id: 1, cohosts: [cohost(2)] };
  // On the hosting club's team, or a cohost's, among other clubs.
  expect(clubsHostEvent([{ id: 1 }], event)).toBe(true);
  expect(clubsHostEvent([{ id: 9 }, { id: 2 }], event)).toBe(true);
  // On other clubs' teams only.
  expect(clubsHostEvent([{ id: 3 }], event)).toBe(false);
  // Signed out, or on no club's team.
  expect(clubsHostEvent([], event)).toBe(false);
  // An event without a club is no one's to run.
  expect(clubsHostEvent([{ id: 1 }], { club_id: null })).toBe(false);
});

/** 1 and 2 are the campus's, 5 is the student union; every other id is a club. */
const HOSTS: NonClubHosts = { campus: new Set([1, 2]), studentGov: new Set([5]), preview: [] };

test("an event is no club's only when no club runs it too, and its host says whose it is", () => {
  expect(eventNonClubKind({ club_id: 1 }, HOSTS)).toBe("campus");
  expect(eventNonClubKind({ club_id: 1, cohosts: [cohost(2)] }, HOSTS)).toBe("campus");
  expect(eventNonClubKind({ club_id: 5 }, HOSTS)).toBe("student_gov");
  expect(eventNonClubKind({ club_id: 5, cohosts: [cohost(1)] }, HOSTS)).toBe("student_gov");
  expect(eventNonClubKind({ club_id: 1, cohosts: [cohost(2), cohost(3)] }, HOSTS)).toBeNull();
  expect(eventNonClubKind({ club_id: 5, cohosts: [cohost(3)] }, HOSTS)).toBeNull();
  expect(eventNonClubKind({ club_id: 3, cohosts: [cohost(1)] }, HOSTS)).toBeNull();
  // An event no host is known for is a club's, and for every other reader everything is.
  expect(eventNonClubKind({ club_id: null }, HOSTS)).toBeNull();
  expect(eventNonClubKind({ club_id: 1 }, null)).toBeNull();
  expect(eventNonClubKind({ club_id: 5 }, null)).toBeNull();
});

test("only events the campus runs alone count as its own: the union's do not, nor one they run together", () => {
  expect(isCampusEvent({ club_id: 1, cohosts: [cohost(2)] }, HOSTS)).toBe(true);
  expect(isCampusEvent({ club_id: 5 }, HOSTS)).toBe(false);
  expect(isCampusEvent({ club_id: 1, cohosts: [cohost(5)] }, HOSTS)).toBe(false);
  expect(isCampusEvent({ club_id: 1 }, null)).toBe(false);
});

test("the host choice splits every event between the clubs and the institution", () => {
  const events = { office: { club_id: 1 }, union: { club_id: 5 }, club: { club_id: 3 }, together: { club_id: 5, cohosts: [cohost(3)] } };
  const listed = (scope: Parameters<typeof isInHostScope>[1], hosts: NonClubHosts | null = HOSTS) =>
    Object.entries(events).filter(([, event]) => isInHostScope(event, scope, hosts)).map(([name]) => name);
  expect(listed("clubs")).toEqual(["club", "together"]);
  expect(listed("institutional")).toEqual(["office", "union"]);
  expect(listed("all")).toEqual(Object.keys(events));
  // To every other reader each host is a club, so no choice leaves anything out.
  expect(listed("clubs", null)).toEqual(Object.keys(events));
  expect(listed("institutional", null)).toEqual(Object.keys(events));
});

test("the clubs directory follows the same choice by the same rule as the events", () => {
  const listed = (scope: Parameters<typeof isClubInHostScope>[1], hosts: NonClubHosts | null = HOSTS) =>
    [1, 3, 5].filter(id => isClubInHostScope(id, scope, hosts));
  expect(listed("clubs")).toEqual([3]);
  expect(listed("institutional")).toEqual([1, 5]);
  expect(listed("all")).toEqual([1, 3, 5]);
  expect(listed("clubs", null)).toEqual([1, 3, 5]);
  expect(listed("institutional", null)).toEqual([1, 3, 5]);
});

test("a club goes before the campus or the union on the badge of an event they run together", () => {
  const event = { club_id: 1, club: "Athletics", club_logo_url: "a.png", verified: true, cohosts: [cohost(2), cohost(3)] };
  const together = {
    club_id: 3, club: "Club 3", club_logo_url: null, verified: false,
    cohosts: [{ id: 1, club_name: "Athletics", logo_url: "a.png" }, cohost(2)],
  };
  expect(clubsFirst(event, HOSTS)).toEqual(together);
  expect(clubsFirst(event, { ...HOSTS, campus: new Set([2]), studentGov: new Set([1]) })).toEqual(together);
  // Every other badge names its hosts as listed.
  const none: ReadonlySet<number> = new Set();
  expect(clubsFirst(event, null)).toBe(event);
  expect(clubsFirst(event, { ...HOSTS, studentGov: new Set([3]) })).toBe(event);
  expect(clubsFirst(event, { ...HOSTS, campus: new Set([2]), studentGov: none })).toBe(event);
});

test("the directory tells everyone a school's other hosts only once its campus events are open", () => {
  expect(openNonClubHosts({ slug: "tmu" } as SchoolSummary)).toBeNull();
  expect(openNonClubHosts(undefined)).toBeNull();
  const open = { slug: "tmu", non_club_hosts: { campus: [1, 2], student_gov: [5] } } as unknown as SchoolSummary;
  expect(openNonClubHosts(open)).toEqual(HOSTS);
  // One set per school, so cards that compare it are not drawn again.
  expect(openNonClubHosts(open)).toBe(openNonClubHosts(open));
});

test("a page's numbers count what its default list shows", () => {
  const events = [{ club_id: 1, sports_game: true }, { club_id: 5 }, { club_id: 3 }, { club_id: 1, cohosts: [cohost(3)] }];
  expect(defaultHostEvents(events, HOSTS)).toEqual([events[2], events[3]]);
  expect(defaultHostEvents(events, null)).toEqual(events);
});

test("varsity games stay the institution's unless the setting lists them with the clubs'", () => {
  const game = { club_id: 1, sports_game: true };
  expect(isInHostScope(game, "clubs", HOSTS)).toBe(false);
  expect(isInHostScope(game, "clubs", HOSTS, true)).toBe(true);
  expect(isInHostScope(game, "institutional", HOSTS, true)).toBe(true);
  // Only the games: an office's fair stays out.
  expect(isInHostScope({ club_id: 1, sports_game: false }, "clubs", HOSTS, true)).toBe(false);
});

test("the varsity games chip widens Clubs only alone, and not when the setting lists games there", () => {
  const applied = (varsityGames: boolean, gamesWithClubs?: boolean) =>
    (["clubs", "all", "institutional"] as const).map(scope => resolveHostScope(scope, varsityGames, gamesWithClubs));
  expect(applied(false)).toEqual(["clubs", "all", "institutional"]);
  expect(applied(true)).toEqual(["all", "all", "institutional"]);
  expect(applied(true, true)).toEqual(["clubs", "all", "institutional"]);
});
