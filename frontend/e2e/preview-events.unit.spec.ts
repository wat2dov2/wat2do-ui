import { expect, test } from "@playwright/test";
import { isCampusEvent, type NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import { newestAnnouncedEvent } from "../src/features/events/api/events.api";
import { buildEventHighlights } from "../src/features/events/lib/eventHighlights";
import { filterEvents } from "../src/features/search/api/searchService";
import { useSearchStore } from "../src/features/search/store/search.store";
import type { Event, EventHostScope } from "../src/shared/types";
import { getRecencyBadge, newlyAddedSince } from "../src/shared/utils/date";
import { getEventImageStatus } from "../src/shared/utils/event";

const NOW_MS = Date.parse("2027-01-11T14:00:00Z");
/** 7 is an office of the campus's; every other id is a club. */
const HOSTS: NonClubHosts = { campus: new Set([7]), studentGov: new Set(), preview: [] };
/** As `GET /events/campus` gives an event of a campus calendar, loaded an hour ago. */
const preview = {
  id: 12, preview: true, title: "Speed Friending", club: "Renison Student Experience", club_id: 7, club_logo_url: null, cohosts: [],
  description: "Meet people", location: "REN Atrium", category: "Games & Recreation", school: "uwaterloo",
  occurrences: [{ id: "a", dtstart_utc: "2027-01-12T20:30:00Z", dtend_utc: "2027-01-12T21:30:00Z" }],
  source_image_url: "https://media.wat2do.io/event-images/speed.jpg", source_url: null, registration: false, verified: false,
  featured: false, cancelled: false, is_directory_event: false, title_svg: null, added_at: "2027-01-11T13:00:00Z", announced_at: null,
} as unknown as Event;

test("a campus calendar's event is never new, though it was loaded an hour ago", () => {
  expect(getEventImageStatus(preview, false)).toBeUndefined();
  expect(getRecencyBadge({ announcedAt: preview.announced_at, addedAt: preview.added_at, updatedAt: null }, new Date(NOW_MS))).toBeUndefined();
  expect(buildEventHighlights([preview], NOW_MS, null).fresh).toEqual([]);
  expect(newestAnnouncedEvent([preview], NOW_MS)).toBeNull();
  expect(filterEvents([preview], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null, hostScope: "all",
    addedSince: newlyAddedSince(new Date(NOW_MS)), startNowMs: NOW_MS,
  }, () => "America/Toronto")).toEqual([]);
});

test("its organization decides what it is, not the calendar it came from", () => {
  expect(isCampusEvent(preview, HOSTS)).toBe(true);
  expect(isCampusEvent(preview, null)).toBe(false);
  // A club's event on the same calendar is the club's.
  expect(isCampusEvent({ ...preview, club_id: 9 }, HOSTS)).toBe(false);
  const club: Event = { ...preview, id: 40, preview: undefined, club_id: 9 };
  const shown = (hostScope: EventHostScope) => filterEvents([club, preview], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: HOSTS, hostScope, startNowMs: NOW_MS,
  }, () => "America/Toronto").map(event => event.id);
  expect(shown("all").toSorted((a, b) => a - b)).toEqual([12, 40]);
  expect(shown("clubs")).toEqual([40]);
  expect(shown("institutional")).toEqual([12]);
  expect(buildEventHighlights([preview, club], NOW_MS, HOSTS).fresh.map(event => event.id)).not.toContain(12);
});
