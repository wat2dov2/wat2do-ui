import { expect, test } from "@playwright/test";
import type { Club, Event } from "../src/shared/types";
import type { AdminCampusPartner } from "../src/features/admin/api/admin.api";
import { campusPartnerTotals } from "../src/features/admin/lib/campusPartners";
import {
  campusPartnerPageUrl,
  campusPartnerReportUrl,
  eventsThisWeek,
  formatMonth,
  monthChange,
  partnerPageClubs,
  shiftMonth,
} from "../src/features/clubs/lib/campusPartners";
import { claimCampusPartner, claimClubHref } from "../src/features/clubs/lib/claimClub";

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function openSite(origin: string) {
  const url = new URL(origin);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: url.origin, protocol: url.protocol, hostname: url.hostname, port: url.port } },
  });
}

test.afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

function club(id: number, club_name: string, verified: boolean, ig: string | null = null): Club {
  return { id, club_name, verified, ig, school: "uwaterloo", status: "approved", categories: [], club_page: "", discord: null, club_type: "club" };
}

test("a claim link from a partner's page names the partner, and the club page reads it back", () => {
  expect(claimClubHref({ id: 4821, school: "uwaterloo" }, "uwaterloo", "wusa-clubs")).toBe("/clubs/4821?claim=1&partner=wusa-clubs");
  expect(claimClubHref({ id: 4821, school: "uwaterloo" }, "uwaterloo")).toBe("/clubs/4821?claim=1");
  expect(claimCampusPartner(new URLSearchParams("claim=1&partner=wusa-clubs"))).toBe("wusa-clubs");
  // Only a claim link names a partner: the address alone opens no claim.
  expect(claimCampusPartner(new URLSearchParams("partner=wusa-clubs"))).toBeNull();
  expect(claimCampusPartner(new URLSearchParams("claim=1&partner="))).toBeNull();
});

test("a partner's links open on its own school's site", () => {
  openSite("https://ualberta.wat2do.io");
  expect(campusPartnerPageUrl({ school: "uwaterloo", slug: "wusa-clubs" })).toBe("https://uwaterloo.wat2do.io/partners/wusa-clubs");
  expect(campusPartnerReportUrl({ school: "uwaterloo" }, "99999999-9999-4999-8999-999999999995"))
    .toBe("https://uwaterloo.wat2do.io/partner-reports/99999999-9999-4999-8999-999999999995");
  openSite("http://utsc.wat2do.localhost:3100");
  expect(campusPartnerPageUrl({ school: "uwaterloo", slug: "wusa-clubs" })).toBe("http://uwaterloo.wat2do.localhost:3100/partners/wusa-clubs");
});

test("the partner page lists clubs still to claim apart from those already run, by name or handle", () => {
  const clubs = [club(1, "UW Chess Club", false, "uwchess"), club(2, "UW Anime Club", true), club(3, "UW Board Games Club", false)];
  expect(partnerPageClubs(clubs, "unclaimed", "").map((item) => item.id)).toEqual([3, 1]);
  expect(partnerPageClubs(clubs, "claimed", "").map((item) => item.id)).toEqual([2]);
  expect(partnerPageClubs(clubs, "unclaimed", " CHESS ").map((item) => item.id)).toEqual([1]);
  expect(partnerPageClubs(clubs, "unclaimed", "uwchess").map((item) => item.id)).toEqual([1]);
  expect(partnerPageClubs(clubs, "claimed", "chess")).toEqual([]);
});

test("the week's events are the events page's This week, soonest first", () => {
  // Thursday 2026-12-17, noon in Waterloo.
  const now = Date.parse("2026-12-17T17:00:00Z");
  const at = (id: number, start: string) => ({
    id, title: `Event ${id}`, school: "uwaterloo", location: "SLC", price: 0, food: [], added_at: start,
    occurrences: [{ id: `o${id}`, dtstart_utc: start, dtend_utc: null }],
  }) as unknown as Event;
  const events = [
    at(1, "2026-12-19T23:00:00Z"), // Saturday
    at(2, "2026-12-17T23:00:00Z"), // tonight
    at(3, "2026-12-22T23:00:00Z"), // next Tuesday
    at(4, "2026-12-16T23:00:00Z"), // yesterday
  ];
  // The events page reads today from the clock, so the test sets it.
  const realNow = Date.now;
  Date.now = () => now;
  try {
    expect(eventsThisWeek(events, () => "America/Toronto", now).map((event) => event.id)).toEqual([2, 1]);
  } finally {
    Date.now = realNow;
  }
});

test("months step across years and read as the reader's language names them", () => {
  expect(shiftMonth("2026-12", 1)).toBe("2027-01");
  expect(shiftMonth("2027-01", -1)).toBe("2026-12");
  expect(shiftMonth("2026-03", -12)).toBe("2025-03");
  expect(formatMonth("2026-12", "en")).toBe("December 2026");
  expect(formatMonth("2026-12", "fr")).toBe("décembre 2026");
});

test("a month compares with the one before, with no percentage from nothing", () => {
  expect(monthChange(12, 8)).toEqual({ kind: "up", delta: 4, percent: 50 });
  expect(monthChange(3, 0)).toEqual({ kind: "up", delta: 3, percent: null });
  expect(monthChange(5, 10)).toEqual({ kind: "down", delta: 5, percent: 50 });
  expect(monthChange(7, 7)).toEqual({ kind: "same" });
});

test("clubs onboarded per partner averages the partners' approved claims", () => {
  const partner = (clubs_onboarded: number) => ({ clubs_onboarded }) as AdminCampusPartner;
  expect(campusPartnerTotals([])).toEqual({ partners: 0, clubsOnboarded: 0, clubsPerPartner: 0 });
  expect(campusPartnerTotals([partner(12), partner(3), partner(0)])).toEqual({ partners: 3, clubsOnboarded: 15, clubsPerPartner: 5 });
  expect(campusPartnerTotals([partner(1), partner(2), partner(2)])).toEqual({ partners: 3, clubsOnboarded: 5, clubsPerPartner: 1.7 });
});
