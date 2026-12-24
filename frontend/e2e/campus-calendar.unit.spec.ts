import { expect, test } from "@playwright/test";
import { isCampusEvent, type NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import { campusCalendarEvent } from "../src/features/events/lib/campusCalendar";
import { buildEventHighlights } from "../src/features/events/lib/eventHighlights";
import { filterEvents } from "../src/features/search/api/searchService";
import { useSearchStore } from "../src/features/search/store/search.store";
import type { Event, EventHostScope } from "../src/shared/types";
import { getRecencyBadge, newlyAddedSince } from "../src/shared/utils/date";
import { getEventImageStatus } from "../src/shared/utils/event";

const NOW_MS = Date.parse("2027-01-11T14:00:00Z");
const NO_NON_CLUBS: NonClubHosts = { campus: new Set(), studentGov: new Set() };
const calendar = campusCalendarEvent({
  id: 12, title: "Speed Friending", host: "Renison Student Experience", description: "Meet people", location: "REN Atrium",
  category: "Games & Recreation", added_at: "2027-01-11T13:00:00Z",
  occurrences: [{ dtstart_utc: "2027-01-12T20:30:00Z", dtend_utc: "2027-01-12T21:30:00Z" }],
  image_url: "https://media.wat2do.io/event-images/speed.jpg",
}, "uwaterloo");

test("a department calendar's event names its host and is never taken for a saved event", () => {
  expect(calendar).toMatchObject({ id: -12, club: "Renison Student Experience", club_id: null, campus_calendar: true, registration: false, source_image_url: "https://media.wat2do.io/event-images/speed.jpg" });
  expect(calendar).not.toHaveProperty("source_url");
  expect(new Set(calendar.occurrences!.map(occurrence => occurrence.id)).size).toBe(1);
});

test("a department calendar's event is never new, though it was loaded an hour ago", () => {
  expect(getEventImageStatus(calendar, false)).toBeUndefined();
  expect(getRecencyBadge({ announcedAt: calendar.announced_at, addedAt: calendar.added_at, updatedAt: null }, new Date(NOW_MS))).toBeUndefined();
  expect(buildEventHighlights([calendar], NOW_MS, null).fresh).toEqual([]);
  expect(filterEvents([calendar], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: null, hostScope: "all",
    addedSince: newlyAddedSince(new Date(NOW_MS)), startNowMs: NOW_MS,
  }, () => "America/Toronto")).toEqual([]);
});

test("it is the campus's own for the accounts trying campus events out, at a school with no campus club too", () => {
  expect(isCampusEvent(calendar, NO_NON_CLUBS)).toBe(true);
  expect(isCampusEvent(calendar, null)).toBe(false);
  const club = { ...calendar, id: 40, campus_calendar: undefined, club_id: 9 } as Event;
  const shown = (hostScope: EventHostScope) => filterEvents([club, calendar], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], nonClubs: NO_NON_CLUBS, hostScope, startNowMs: NOW_MS,
  }, () => "America/Toronto").map(event => event.id);
  expect(shown("all").toSorted((a, b) => a - b)).toEqual([-12, 40]);
  expect(shown("clubs")).toEqual([40]);
  expect(shown("institutional")).toEqual([-12]);
  expect(buildEventHighlights([calendar, club], NOW_MS, NO_NON_CLUBS).fresh.map(event => event.id)).not.toContain(-12);
});
