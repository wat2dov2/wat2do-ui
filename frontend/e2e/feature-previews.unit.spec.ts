import { expect, test } from "@playwright/test";
import { buildFeaturePreviews } from "../src/features/contact/lib/buildFeaturePreviews";
import type { Club, Event, Position } from "../src/shared/types";

/*
 * What the About page's cards show of a school: only its own events, clubs and
 * open positions, and nothing in place of what it does not have.
 */

const NOW = Date.parse("2027-01-10T17:00:00Z");
const TIME_ZONE = "America/Toronto";
const DAY = 86_400_000;

const event = (id: number, inDays: number, fields: Partial<Event> = {}) => ({
  id, title: `Event ${id}`, club_id: id, location: "Main Hall", category: "Business", source_image_url: `https://media.test/${id}.jpg`,
  occurrences: [{ dtstart_utc: new Date(NOW + inDays * DAY).toISOString(), dtend_utc: new Date(NOW + inDays * DAY + 3_600_000).toISOString() }],
  ...fields,
}) as Event;
const club = (id: number, event_count: number, logo_url: string | null = `logo-${id}.png`) => ({ id, event_count, logo_url }) as Club;
const position = (id: number, fields: Partial<Position> = {}) => ({
  id, title: "Treasurer", club_id: id, club_name: "Chess Club", is_active: true, source_gone: false,
  deadline_at: null, deadline_date: null, added_at: new Date(NOW - DAY).toISOString(), ...fields,
}) as Position;

const build = (school: Partial<Parameters<typeof buildFeaturePreviews>[0]>) =>
  buildFeaturePreviews({ events: [], clubs: [], positions: [], buildings: [], timeZone: TIME_ZONE, nowMs: NOW, ...school });

test("the list shows four clubs' events with a poster, soonest first, and the poster card another one", () => {
  const { events, poster } = build({
    events: [
      event(1, 1, { source_image_url: null, club_logo_url: "logo.png" }), event(2, 2), event(3, 3, { club_id: 2 }),
      event(4, 4), event(5, 5, { title: "A name so long that it would not fit in two lines of a small card" }), event(6, 6), event(7, 7), event(8, 8),
    ],
  });
  expect(events.map(({ id }) => id)).toEqual([2, 4, 6, 7]);
  expect(poster?.id).toBe(8);
});

test("a school without posters shows its clubs' logos, and the reminder is for an event with an hour", () => {
  const allDay = { occurrences: [{ dtstart_utc: "2027-01-12T05:00:00Z", dtend_utc: null }] };
  const { events, reminder } = build({
    events: [event(1, 2, { ...allDay, source_image_url: null, club_logo_url: "logo.png" }), event(2, 3, { source_image_url: null })],
  });
  expect(events.map(({ image }) => image)).toEqual([{ src: "logo.png", kind: "logo" }, null]);
  expect(reminder?.id).toBe(2);
});

test("the month marks each day once per kind of event, on the school's calendar, and turns a week before it ends", () => {
  const lateEvening = event(1, 0, { occurrences: [{ dtstart_utc: "2027-01-16T02:00:00Z", dtend_utc: null }] });
  const sameDay = event(2, 0, { occurrences: [{ dtstart_utc: "2027-01-15T17:00:00Z", dtend_utc: null }] });
  const health = event(3, 0, { category: "Health", occurrences: [{ dtstart_utc: "2027-01-15T18:00:00Z", dtend_utc: null }] });
  expect(build({ events: [lateEvening, sameDay, health] }).month).toEqual({ year: 2027, month: 0, days: { 15: ["Business", "Health"] } });
  expect(build({ nowMs: Date.parse("2027-01-26T17:00:00Z") }).month).toEqual({ year: 2027, month: 1, days: {} });
});

test("a building counts the events its name is in and the ones at its door", () => {
  const buildings = [{ id: "SLC", name: "Student Life Centre", code: "SLC", aliases: ["SLC"], lat: 43.4717, lng: -80.5453 }];
  const { places } = build({
    buildings,
    events: [
      event(1, 1, { location: "SLC Great Hall" }),
      event(2, 2, { location: "Black and Gold Room", map_coordinates: [-80.5452, 43.4717] }),
      event(3, 3, { location: "City Hall", map_coordinates: [-80.52, 43.463] }),
    ],
  });
  expect(places).toEqual([{ id: "SLC", count: 2 }]);
});

test("open positions come one per club, the one closing first leading, and never a closed one", () => {
  const { positions } = build({
    positions: [
      position(1), position(2, { deadline_date: "2027-01-20" }), position(3, { deadline_date: "2027-01-12" }),
      position(4, { deadline_date: "2027-01-09" }), position(5, { club_id: 3, deadline_date: "2027-01-13" }),
    ],
  });
  expect(positions?.map(({ id }) => id)).toEqual([3, 2, 1]);
});

test("the clubs are counted whole and shown by their logos, the busiest first", () => {
  expect(build({ clubs: [club(1, 2), club(2, 9), club(3, 50, null)] }).clubs).toEqual({ count: 3, logos: ["logo-2.png", "logo-1.png"] });
});

test("a feed that cannot be read leaves its part out instead of reading zero", () => {
  const { clubs, positions } = build({ clubs: null, positions: null });
  expect([clubs, positions]).toEqual([null, null]);
});
