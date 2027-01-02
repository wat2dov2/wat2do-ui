import { expect, test } from "@playwright/test";
import type { Event } from "../src/shared/types";
import { buildEventStructuredData } from "../src/features/events/lib/eventSeo";
import { campusAddress } from "../src/shared/campus/campusAddresses";
import { controlBox } from "../src/shared/config/controlBox";

const NOW = Date.parse("2026-12-09T15:00:00Z");
const waterloo = { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto" };
const memorial = { slug: "mun", name: "Memorial University of Newfoundland", timezone: "America/St_Johns" };
const berkeley = { slug: "berkeley", name: "University of California, Berkeley", timezone: "America/Los_Angeles" };
const toronto = { slug: "utsg", name: "University of Toronto St. George", timezone: "America/Toronto" };

function event(overrides: Partial<Event> = {}): Event {
  return {
    id: 64369,
    school: "uwaterloo",
    title: "CramFest",
    description: "A full day of quiet study space and snacks before exams.",
    location: "White Room, Sweeney Hall",
    map_location: "Sweeney Hall, St. Jerome's University, 290 Westmount Rd N, Waterloo, ON",
    map_coordinates: null,
    price: 0,
    club: "SJU Lead",
    club_id: 33916,
    cancelled: false,
    source_image_url: "https://media.wat2do.io/event-images/cramfest.jpg",
    occurrences: [{ id: "a", dtstart_utc: "2026-12-10T15:00:00Z", dtend_utc: "2026-12-10T21:00:00Z" }],
    ...overrides,
  } as Event;
}

/** The Events the page would mark up, or null when it marks up none. */
function events(listing: Event, school = waterloo): Record<string, unknown>[] | null {
  const data = buildEventStructuredData(listing, school, NOW);
  if (!data) return null;
  expect(data["@context"]).toBe("https://schema.org");
  return data["@graph"] as Record<string, unknown>[];
}

test("an in-person event gets Google's Event with its venue, school clock, host and price", () => {
  expect(events(event())).toEqual([{
    "@type": "Event",
    name: "CramFest",
    description: "A full day of quiet study space and snacks before exams.",
    url: "https://uwaterloo.wat2do.io/events/64369",
    image: ["https://media.wat2do.io/event-images/cramfest.jpg"],
    eventStatus: "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location: {
      "@type": "Place",
      name: "White Room, Sweeney Hall",
      address: {
        "@type": "PostalAddress",
        streetAddress: "290 Westmount Rd N",
        addressLocality: "Waterloo",
        addressRegion: "ON",
        addressCountry: "CA",
      },
    },
    organizer: { "@type": "Organization", name: "SJU Lead", url: "https://uwaterloo.wat2do.io/clubs/33916" },
    offers: {
      "@type": "Offer",
      price: 0,
      priceCurrency: "CAD",
      availability: "https://schema.org/InStock",
      url: "https://uwaterloo.wat2do.io/events/64369",
    },
    startDate: "2026-12-10T10:00:00-05:00",
    endDate: "2026-12-10T16:00:00-05:00",
  }]);
});

test("each date still to come is its own Event, soonest first, up to the control box's count", () => {
  const max = controlBox.socialPreviews.eventStructuredDataMaxDates;
  const weekly = Array.from({ length: max + 3 }, (_, week) => ({
    id: `week-${week}`,
    dtstart_utc: new Date(Date.parse("2026-12-02T23:00:00Z") + week * 7 * 86_400_000).toISOString(),
    dtend_utc: null,
  })).reverse();
  const marked = events(event({ occurrences: weekly }))!;
  expect(marked).toHaveLength(max);
  expect(marked[0].startDate).toBe("2026-12-09T18:00:00-05:00");
  expect(marked[0]).not.toHaveProperty("endDate");
  expect(marked.map((item) => item.startDate)).toEqual([...marked.map((item) => item.startDate)].sort());
  expect(events(event({ occurrences: [{ id: "over", dtstart_utc: "2026-12-01T15:00:00Z", dtend_utc: "2026-12-01T16:00:00Z" }] }))).toBeNull();
});

test("dates carry their school's own UTC offset, half hours and daylight time included", () => {
  const summer = [{ id: "s", dtstart_utc: "2027-07-01T15:00:00Z", dtend_utc: null }];
  expect(events(event({ school: "mun", occurrences: summer }), memorial)![0].startDate).toBe("2027-07-01T12:30:00-02:30");
  expect(events(event({ school: "berkeley", occurrences: summer }), berkeley)![0].startDate).toBe("2027-07-01T08:00:00-07:00");
});

test("a day without an hour is marked up as a day", () => {
  const dates = (dtend_utc: string | null) => {
    const [marked] = events(event({ occurrences: [{ id: "a", dtstart_utc: "2026-12-27T05:00:00Z", dtend_utc }] }))!;
    return [marked.startDate, marked.endDate];
  };
  expect(dates(null)).toEqual(["2026-12-27", undefined]);
  expect(dates("2026-12-30T05:00:00Z")).toEqual(["2026-12-27", "2026-12-29"]);
});

test("a place with no street address of its own is put at its campus only when it is on campus", () => {
  const campus = campusAddress("uwaterloo")!;
  const atCampus = (listing: Event) => (events(listing)?.[0]?.location as { address: Record<string, string> } | undefined)?.address;
  const onCampus = { "@type": "PostalAddress", ...campus };
  // A building of the school's table, never geocoded.
  expect(atCampus(event({ location: "PHY 150", map_location: "PHY 150" }))).toEqual(onCampus);
  // The school named in the place, never geocoded.
  expect(atCampus(event({ location: "Grad Lounge", map_location: "Grad Lounge, University of Waterloo, Waterloo, ON" }))).toEqual(onCampus);
  // Geocoded near the campus centre the map uses.
  const [longitude, latitude] = controlBox.eventDiscovery.views.map_campus_centers.uwaterloo;
  expect(atCampus(event({ location: "The Lounge", map_location: "The Lounge", map_coordinates: [longitude + 0.002, latitude] }))).toEqual(onCampus);
  // Geocoded far away, though the text names the school: off campus, so no markup.
  expect(events(event({ location: "Daisy's Saloon", map_location: "Daisy's Saloon, University of Waterloo, Waterloo, ON", map_coordinates: [longitude + 0.1, latitude] }))).toBeNull();
  // Neither: a place still to be announced, or a city.
  expect(events(event({ location: "TBA", map_location: null }))).toBeNull();
  expect(events(event({ location: "Cusco, Peru", map_location: null }))).toBeNull();
});

test("an address the event spells out wins, read with its region, postal code and country", () => {
  const address = (listing: Event, school = waterloo) =>
    (events(listing, school)?.[0]?.location as { address: Record<string, string> } | undefined)?.address;
  expect(address(event({ location: "Studio", map_location: "Studio Sage, 5333 Av. Casgrain #108, Montreal, Quebec H2T 1C1" }))).toMatchObject({
    streetAddress: "5333 Av. Casgrain", addressLocality: "Montreal", addressRegion: "QC", postalCode: "H2T 1C1", addressCountry: "CA",
  });
  expect(address(event({ location: "Fou-Bar", map_location: "Fou-Bar, 525 rue Saint-Jean, Québec, QC" }))).toMatchObject({
    addressLocality: "Québec", addressRegion: "QC",
  });
  expect(address(event({ location: "EOSM", map_location: "2880 Wesbrook Mall, University of British Columbia, Vancouver, BC" }))).toMatchObject({
    streetAddress: "2880 Wesbrook Mall", addressLocality: "Vancouver", addressRegion: "BC",
  });
  // A trip to another country keeps that country, whatever the school's.
  expect(address(event({ school: "utsg", location: "MIT", map_location: "Massachusetts Institute of Technology, 77 Massachusetts Ave, Cambridge, MA" }), toronto)).toMatchObject({
    addressRegion: "MA", addressCountry: "US",
  });
});

test("events for members, invitees, staff or faculty get no markup; students-only events still do", () => {
  for (const description of [
    "Open to club members only.",
    "This is a members-only social.",
    "Invite only, check your email.",
    "Staff only: holiday lunch.",
    "Faculty only reception.",
    "This is a private event.",
    "Événement réservé aux membres.",
  ]) {
    expect(events(event({ description })), description).toBeNull();
  }
  expect(events(event({ description: "Students only, bring your WatCard." }))).not.toBeNull();
  expect(events(event({ description: "We'll meet in the private dining room." }))).not.toBeNull();
});

test("online events get no markup, and a cancelled one says so", () => {
  expect(events(event({ location: "Online (Zoom)", map_location: null }))).toBeNull();
  expect(events(event({ location: "MC 2065 or Zoom", map_location: null }))).toBeNull();
  expect(events(event({ cancelled: true }))![0].eventStatus).toBe("https://schema.org/EventCancelled");
});

test("a US school prices in dollars, and an unknown price or host is left out", () => {
  const marked = events(event({ school: "berkeley", price: 10, location: "Zellerbach Hall", map_location: "Zellerbach Hall, University of California, Berkeley, Berkeley, CA" }), berkeley)![0];
  expect(marked.offers).toMatchObject({ price: 10, priceCurrency: "USD" });
  expect(marked.location).toMatchObject({ address: { streetAddress: campusAddress("berkeley")!.streetAddress, addressCountry: "US" } });
  const bare = events(event({ price: null, club: null, club_id: null }))![0];
  expect(bare).not.toHaveProperty("offers");
  expect(bare).not.toHaveProperty("organizer");
});

test("every school on the map has a well-formed main campus address", () => {
  for (const school of Object.keys(controlBox.eventDiscovery.views.map_campus_centers)) {
    const address = campusAddress(school);
    expect(address, school).not.toBeNull();
    expect(address!.addressRegion, school).toMatch(/^[A-Z]{2}$/);
    expect(address!.streetAddress, school).toMatch(/^\d/);
    expect(address!.postalCode, school).toMatch(address!.addressCountry === "CA" ? /^[A-Z]\d[A-Z] \d[A-Z]\d$/ : /^\d{5}(?:-\d{4})?$/);
  }
});
