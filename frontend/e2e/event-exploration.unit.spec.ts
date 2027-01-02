import { expect, test } from "@playwright/test";
import type { TFunction } from "i18next";
import type { Event } from "../src/shared/types";
import { eventToPreview } from "../src/features/auth/utils/eventPreview";
import { toCalendarEvents } from "../src/features/events/lib/calendarEvents";
import { controlBox } from "../src/shared/config/controlBox";
import { getEventImageStatus, getEventStreetAddress } from "../src/shared/utils/event";
import { getRecencyBadge } from "../src/shared/utils/date";

function event(occurrences: Event["occurrences"]): Event {
  return { id: 1, title: "Cooking night", occurrences } as Event;
}

test("calendar expands recurring occurrences in the school clock, including DST", () => {
  const listing = event([
    { id: "before", dtstart_utc: "2026-10-30T22:00:00Z", dtend_utc: "2026-10-30T23:00:00Z" },
    { id: "after", dtstart_utc: "2026-11-06T23:00:00Z", dtend_utc: "2026-11-07T00:00:00Z" },
  ]);
  const calendar = toCalendarEvents([listing], "America/Toronto");
  expect(calendar).toHaveLength(2);
  expect(calendar.map(item => item.start.getHours())).toEqual([18, 18]);
  expect(calendar.map(item => item.end.getHours())).toEqual([19, 19]);
  expect(calendar[0].event).toBe(listing);
  expect(calendar[0].id).not.toBe(calendar[1].id);
});

test("calendar keeps a day without an hour above the hours, not at midnight", () => {
  const calendar = toCalendarEvents([event([
    { id: "day", dtstart_utc: "2027-01-15T05:00:00Z", dtend_utc: null },
    { id: "party", dtstart_utc: "2027-01-15T05:00:00Z", dtend_utc: "2027-01-15T08:00:00Z" },
    { id: "talk", dtstart_utc: "2027-01-15T23:00:00Z", dtend_utc: null },
  ])], "America/Toronto");
  expect(calendar.map(item => item.allDay)).toEqual([true, false, false]);
  expect(calendar[0].start.getDate()).toBe(15);
});

test("calendar bounds undated ends using the feed visibility rule and rejects invalid ranges", () => {
  const calendar = toCalendarEvents([event([
    { id: "no-end", dtstart_utc: "2026-10-06T22:00:00Z", dtend_utc: null },
    { id: "bad-start", dtstart_utc: "invalid", dtend_utc: null },
    { id: "backwards", dtstart_utc: "2026-10-06T22:00:00Z", dtend_utc: "2026-10-06T21:00:00Z" },
  ])], "America/Toronto");
  expect(calendar).toHaveLength(1);
  expect(calendar[0].end.getTime() - calendar[0].start.getTime()).toBe(controlBox.eventDiscovery.eventWithoutEndVisibilityMs);
});

test("street extraction never treats room numbers or campus buildings as street addresses", () => {
  expect(getEventStreetAddress("Columbia Icefield (CIF), 220 Columbia St W, Waterloo, ON")).toBe("220 Columbia St W");
  expect(getEventStreetAddress("Room 2034, Student Life Centre")).toBeNull();
  expect(getEventStreetAddress("2034 Main Hall, University of Waterloo")).toBeNull();
  expect(getEventStreetAddress("University of Waterloo, Online")).toBeNull();
  expect(getEventStreetAddress("845 rue Sherbrooke Ouest, Montréal, Québec")).toBe("845 rue Sherbrooke Ouest");
  expect(getEventStreetAddress("Learning Crossroads, 100 Louis-Pasteur Private, Ottawa")).toBe("100 Louis-Pasteur Private");
  expect(getEventStreetAddress("1400 Boulevard De Maisonneuve Ouest, Montréal, Quebec H3G 2V8, Canada")).toBe("1400 Boulevard De Maisonneuve Ouest");
  for (const address of ["1 Discovery Pkwy NW", "2 Innovation Cir NE", "3 Campus Sq SW", "4 National Parkway SE", "5 University Avenue Nord", "6 Campus Road Sud", "7 College Street Est", "8 Avenue Road West", "9 University Private", "10 Nadolny Sachs Pvt", "1961 East Mall", "45 Rockefeller Plaza", "128 Queens Quay E", "1998 Broadway", "5385 Av. Gatineau", "5615A Chem. de la Côte-des-Neiges", "397A rue Sainte-Catherine Ouest"]) {
    expect(getEventStreetAddress(`${address}, Waterloo`)).toBe(address);
  }
  expect(getEventStreetAddress("Atlas Boxing, 1230 Sheppard Ave W Unit 2, North York, ON")).toBe("1230 Sheppard Ave W");
  expect(getEventStreetAddress("Studio Sage, 5333 Av. Casgrain #108, Montreal")).toBe("5333 Av. Casgrain");
  expect(getEventStreetAddress("2034 Student Life Centre, University of Waterloo")).toBeNull();
});

test("getRecencyBadge prefers new, then updated, then nothing", () => {
  const now = new Date("2026-11-01T12:00:00Z");
  const recent = "2026-11-01T06:00:00Z"; // 6h ago, inside the 24h window
  const old = "2026-10-20T12:00:00Z"; // ~12 days ago, outside the window
  const badge = (announcedAt: string | null, addedAt: string, updatedAt: string | null) =>
    getRecencyBadge({ announcedAt, addedAt, updatedAt }, now);

  // Announced within the window wins, even when it was also just changed.
  expect(badge(recent, recent, null)).toBe("new");
  expect(badge(recent, recent, recent)).toBe("new");
  expect(badge(recent, recent, old)).toBe("new");

  // Added long ago but changed within the window shows updated.
  expect(badge(old, old, recent)).toBe("updated");

  // Never changed, or changed long ago, shows no recency badge.
  expect(badge(old, old, null)).toBeUndefined();
  expect(badge(old, old, old)).toBeUndefined();

  // A stamp at or before creation is not an edit (positions start updated_at == added_at).
  expect(badge(old, old, "2026-10-20T11:59:00Z")).toBeUndefined();
});

test("an event's picture shows one status: subscribed, then featured, then new, then updated", () => {
  const now = new Date("2026-12-26T20:00:00Z");
  const recent = "2026-12-26T14:00:00Z";
  const old = "2026-12-10T12:00:00Z";
  const status = (featured: boolean, isGoing: boolean, announcedAt = old, updatedAt: string | null = null) =>
    getEventImageStatus({ featured, announced_at: announcedAt, added_at: announcedAt, last_source_changed_at: updatedAt }, isGoing, now);

  expect(status(true, true, recent)).toBe("going");
  expect(status(true, false, recent)).toBe("featured");
  expect(status(true, false, old, recent)).toBe("featured");
  expect(status(true, false)).toBe("featured");
  expect(status(false, true, recent)).toBe("going");
  expect(status(false, false, recent)).toBe("new");
  expect(status(false, false, old, recent)).toBe("updated");
  expect(status(false, false)).toBeUndefined();
});

test("New counts from when the club posted, up to 24 hours, and a late find is neither new nor updated", () => {
  const now = new Date("2026-12-23T20:00:00Z");
  const hoursAgo = (hours: number) => new Date(now.getTime() - hours * 3_600_000).toISOString();
  const badge = (announcedAt: string | null, updatedAt: string | null = null) =>
    getRecencyBadge({ announcedAt, addedAt: hoursAgo(2), updatedAt }, now);

  expect(badge(hoursAgo(23))).toBe("new");
  expect(badge(hoursAgo(24))).toBe("new");
  expect(badge(hoursAgo(25))).toBeUndefined();
  // Nothing says when a directory page or a department's calendar listed it.
  expect(badge(null)).toBeUndefined();
  // We added it two hours ago, so a change since then is not an update of something the reader knew.
  expect(badge(hoursAgo(25), hoursAgo(1))).toBeUndefined();
  expect(badge(null, hoursAgo(1))).toBeUndefined();

  // The login and landing previews show the same badge.
  const preview = (announced_at: string | null) => eventToPreview(
    { id: 1, title: "Chess night", occurrences: [], registration: false, added_at: new Date().toISOString(), announced_at } as unknown as Event,
    "America/Toronto", "en", ((key: string) => key) as unknown as TFunction,
  ).isNew;
  expect(preview(new Date(Date.now() - 23 * 3_600_000).toISOString())).toBe(true);
  expect(preview(new Date(Date.now() - 25 * 3_600_000).toISOString())).toBe(false);
  expect(preview(null)).toBe(false);
});
