import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { getRedirectUrl, getRewrittenUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server.js";
import type { NextRequest as NextRequestType } from "next/server";
import type { School } from "../src/shared/api/schools.api";
import type { Club, Event } from "../src/shared/types";

const require = createRequire(import.meta.url);
const { NextRequest }: { NextRequest: typeof NextRequestType } = require("next/server");

/** The API's records as the page's snapshots return them; anything else has no public page. */
let events: Record<number, Partial<Event>> = {};
let clubs: Record<number, Partial<Club>> = {};
/** The schools the API knows, hidden ones included; any other slug is made up. */
let schools: Record<string, Pick<School, "hidden">> = {};
let apiDown = false;
const read = <T>(records: Record<string | number, T>, id: string | number) => {
  if (apiDown) throw new Error("API unavailable");
  return records[id] ?? null;
};

function stub(path: string, overrides: Record<string, unknown>) {
  const real = require(path);
  const entry = require.cache[require.resolve(path)]!;
  entry.exports = { ...real, ...overrides };
  return () => { entry.exports = real; };
}
const restoreEvents = stub("../src/features/events/api/eventFeed.server", { getEventDetailSnapshot: async (id: number) => read(events, id) });
const restoreClubs = stub("../src/features/clubs/api/clubDirectory.server", { getClubDetailSnapshot: async (id: number) => read(clubs, id) });
const restoreSchools = stub("../src/shared/api/schools.server", { getSchool: async (slug: string) => read(schools, slug) });
const { proxy, config } = require("../src/proxy") as typeof import("../src/proxy");
restoreEvents();
restoreClubs();
restoreSchools();

test.beforeEach(() => {
  events = { 7: { id: 7, school: "uwaterloo" }, 8: { id: 8, school: null }, 9: { id: 9, school: "testu" } };
  clubs = { 3: { id: 3, school: "utm" } };
  schools = { uwaterloo: { hidden: false }, utm: { hidden: false }, udem: { hidden: false }, testu: { hidden: true } };
  apiDown = false;
});

function open(path: string, { host = "uwaterloo.wat2do.io", fetchDest }: { host?: string; fetchDest?: string } = {}) {
  const headers: Record<string, string> = { "x-forwarded-host": host };
  if (fetchDest) headers["sec-fetch-dest"] = fetchDest;
  return proxy(new NextRequest(`https://${host}${path}`, { headers }));
}

/** The response lets the page render: no rewrite, no redirect. */
function rendersPage(response: Response) {
  return response.headers.get("x-middleware-next") === "1" && getRedirectUrl(response as never) === null && getRewrittenUrl(response as never) === null;
}

test("every page is checked, never Next's own files, the API or a file such as robots.txt", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
  for (const url of ["/", "/landing", "/events", "/events/18910", "/clubs/25672", "/events/submit", "/positions", "/schools", "/qr/abc"]) {
    expect(matches(url), url).toBe(true);
  }
  for (const url of ["/_next/static/chunks/app.js", "/api/discovery", "/robots.txt", "/sitemap.xml", "/og-image.png", "/favicon.ico"]) {
    expect(matches(url), url).toBe(false);
  }
});

test("only an event's or club's own page waits on its record, never the pages beside it", async () => {
  events = {};
  clubs = {};
  for (const path of ["/events", "/clubs", "/events/submit", "/clubs/new", "/positions", "/events/1/tickets", "/club-panel/events/1"]) {
    expect(rendersPage(await open(path)), path).toBe(true);
  }
});

test("a subdomain that names no school answers with the site's not-found page, on every page", async () => {
  for (const path of ["/", "/landing", "/events", "/clubs/3", "/about"]) {
    const response = await open(path, { host: "zzqseotest.wat2do.io" });
    expect(getRewrittenUrl(response as never), path).toBe("https://zzqseotest.wat2do.io/_not-found");
  }
  // A poster's QR code reaches its destination whatever address it carries.
  expect(rendersPage(await open("/qr/abc", { host: "zzqseotest.wat2do.io" }))).toBe(true);
});

test("a hidden school's site still opens, and tells crawlers to keep every page out of search", async () => {
  for (const path of ["/landing", "/events", "/events/9"]) {
    const response = await open(path, { host: "testu.wat2do.io" });
    expect(rendersPage(response), path).toBe(true);
    expect(response.headers.get("x-robots-tag"), path).toBe("noindex");
  }
  const missing = await open("/events/999999998", { host: "testu.wat2do.io" });
  expect(getRewrittenUrl(missing as never)).toBe("https://testu.wat2do.io/_not-found");
  expect(missing.headers.get("x-robots-tag")).toBe("noindex");
});

test("a live school's site and the hosts that name no school are left for search", async () => {
  for (const [path, host] of [["/events", "uwaterloo.wat2do.io"], ["/landing", "udem.wat2do.io"], ["/events", "wat2do.io"], ["/events", "www.wat2do.io"], ["/events", "localhost:3000"]]) {
    const response = await open(path, { host });
    expect(rendersPage(response), `${host}${path}`).toBe(true);
    expect(response.headers.get("x-robots-tag"), `${host}${path}`).toBeNull();
  }
});

test("a record on its own school's site renders, on any page id the API knows", async () => {
  expect(rendersPage(await open("/events/7"))).toBe(true);
  // An event without a school belongs to the default school.
  expect(rendersPage(await open("/events/8"))).toBe(true);
  expect(rendersPage(await open("/clubs/3", { host: "utm.wat2do.io" }))).toBe(true);
  // Hosts other than wat2do.io serve every school.
  expect(rendersPage(await open("/clubs/3", { host: "localhost:3000" }))).toBe(true);
});

test("a record with no public page answers with the site's not-found page", async () => {
  for (const path of ["/events/999999998", "/clubs/999999998", "/events/0"]) {
    const response = await open(path);
    expect(getRewrittenUrl(response as never), path).toBe("https://uwaterloo.wat2do.io/_not-found");
  }
});

test("a record of another school moves to that school's site for good", async () => {
  const club = await open("/clubs/3");
  expect(club.status).toBe(308);
  expect(getRedirectUrl(club as never)).toBe("https://utm.wat2do.io/clubs/3");
  const event = await open("/events/7", { host: "udem.wat2do.io" });
  expect(event.status).toBe(308);
  expect(getRedirectUrl(event as never)).toBe("https://uwaterloo.wat2do.io/events/7");
});

test("the browser's own fetches and an unreadable API never wait on or change the page", async () => {
  // In-app navigations and prefetches: the page handles them, so their loading state shows at once.
  apiDown = true;
  expect(rendersPage(await open("/clubs/3", { fetchDest: "empty" }))).toBe(true);
  expect(rendersPage(await open("/events/999999998", { fetchDest: "empty" }))).toBe(true);
  expect(rendersPage(await open("/landing", { host: "zzqseotest.wat2do.io", fetchDest: "empty" }))).toBe(true);
  // A document whose school or record cannot be read renders as it would without the check.
  const errors: unknown[][] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    expect(rendersPage(await open("/events/7", { fetchDest: "document" }))).toBe(true);
    expect(rendersPage(await open("/landing", { host: "zzqseotest.wat2do.io" }))).toBe(true);
  } finally {
    console.error = log;
  }
  expect(errors).toEqual([
    ["School check failed for uwaterloo.wat2do.io:", new Error("API unavailable")],
    ["Record page check failed for /events/7:", new Error("API unavailable")],
    ["School check failed for zzqseotest.wat2do.io:", new Error("API unavailable")],
  ]);
});
