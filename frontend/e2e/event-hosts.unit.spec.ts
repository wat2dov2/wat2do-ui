import { expect, test } from "@playwright/test";
import { clubsFirst, isCampusEvent } from "../src/features/clubs/lib/campusClubs";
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

test("an event is the campus's only when no club runs it too", () => {
  const campus = new Set([1, 2]);
  expect(isCampusEvent({ club_id: 1 }, campus)).toBe(true);
  expect(isCampusEvent({ club_id: 1, cohosts: [cohost(2)] }, campus)).toBe(true);
  expect(isCampusEvent({ club_id: 1, cohosts: [cohost(2), cohost(3)] }, campus)).toBe(false);
  expect(isCampusEvent({ club_id: 3, cohosts: [cohost(1)] }, campus)).toBe(false);
  // An event no club is known for is not the campus's, and for every other reader nothing is.
  expect(isCampusEvent({ club_id: null }, campus)).toBe(false);
  expect(isCampusEvent({ club_id: 1 }, null)).toBe(false);
});

test("a club goes before the campus on the badge of an event both run", () => {
  const event = { club_id: 1, club: "Athletics", club_logo_url: "a.png", verified: true, cohosts: [cohost(2), cohost(3)] };
  const campus = new Set([1, 2]);
  expect(clubsFirst(event, campus)).toEqual({
    club_id: 3, club: "Club 3", club_logo_url: null, verified: false,
    cohosts: [{ id: 1, club_name: "Athletics", logo_url: "a.png" }, cohost(2)],
  });
  // Every other badge names its hosts as listed.
  expect(clubsFirst(event, null)).toBe(event);
  expect(clubsFirst(event, new Set([1, 2, 3]))).toBe(event);
  expect(clubsFirst(event, new Set([2]))).toBe(event);
});
