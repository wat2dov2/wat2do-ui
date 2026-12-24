import { expect, test } from "@playwright/test";
import { isCampusEvent } from "../src/features/clubs/lib/campusClubs";
import { campusCalendarEvent } from "../src/features/events/lib/campusCalendar";
import { buildEventHighlights } from "../src/features/events/lib/eventHighlights";
import { filterEvents } from "../src/features/search/api/searchService";
import { useSearchStore } from "../src/features/search/store/search.store";
import type { Event } from "../src/shared/types";

const NOW_MS = Date.parse("2027-01-11T14:00:00Z");
const NO_CAMPUS_CLUBS: ReadonlySet<number> = new Set();
const calendar = campusCalendarEvent({
  id: 12, title: "Speed Friending", host: "Renison Student Experience", description: "Meet people", location: "REN Atrium",
  category: "Games & Recreation", added_at: "2027-01-10T14:00:00Z",
  occurrences: [{ dtstart_utc: "2027-01-12T20:30:00Z", dtend_utc: "2027-01-12T21:30:00Z" }],
}, "uwaterloo");

test("a department calendar's event names its host and is never taken for a saved event", () => {
  expect(calendar).toMatchObject({ id: -12, club: "Renison Student Experience", club_id: null, campus_calendar: true, registration: false });
  expect(calendar).not.toHaveProperty("source_url");
  expect(new Set(calendar.occurrences!.map(occurrence => occurrence.id)).size).toBe(1);
});

test("it is the campus's own for the accounts trying campus events out, at a school with no campus club too", () => {
  expect(isCampusEvent(calendar, NO_CAMPUS_CLUBS)).toBe(true);
  expect(isCampusEvent(calendar, null)).toBe(false);
  const club = { ...calendar, id: 40, campus_calendar: undefined, club_id: 9 } as Event;
  const shown = (clubsOnly: boolean) => filterEvents([club, calendar], {
    ...useSearchStore.getState(), goingEventIds: [], campusSeasonOptions: [], campusClubIds: NO_CAMPUS_CLUBS, clubsOnly, startNowMs: NOW_MS,
  }, () => "America/Toronto").map(event => event.id);
  expect(shown(false).toSorted((a, b) => a - b)).toEqual([-12, 40]);
  expect(shown(true)).toEqual([40]);
  expect(buildEventHighlights([calendar, club], NOW_MS, NO_CAMPUS_CLUBS).fresh.map(event => event.id)).not.toContain(-12);
});
