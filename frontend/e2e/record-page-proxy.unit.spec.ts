import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { getRedirectUrl, getRewrittenUrl, unstable_doesMiddlewareMatch } from "next/experimental/testing/server.js";
import type { NextRequest as NextRequestType } from "next/server";
import type { Club, Event } from "../src/shared/types";

const require = createRequire(import.meta.url);
const { NextRequest }: { NextRequest: typeof NextRequestType } = require("next/server");

/** The API's records as the page's snapshots return them; anything else has no public page. */
let events: Record<number, Partial<Event>> = {};
let clubs: Record<number, Partial<Club>> = {};
let apiDown = false;
const read = <T>(records: Record<number, T>, id: number) => {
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
const { proxy, config } = require("../src/proxy") as typeof import("../src/proxy");
restoreEvents();
restoreClubs();

test.beforeEach(() => {
  events = { 7: { id: 7, school: "uwaterloo" }, 8: { id: 8, school: null } };
  clubs = { 3: { id: 3, school: "utm" } };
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

test("only an event's or club's own page is checked, never the pages beside it", () => {
  const matches = (url: string) => unstable_doesMiddlewareMatch({ config, url });
  expect(matches("/events/18910")).toBe(true);
  expect(matches("/clubs/25672")).toBe(true);
  for (const url of ["/events", "/clubs", "/events/submit", "/clubs/new", "/positions", "/events/1/tickets", "/club-panel/events/1"]) {
    expect(matches(url), url).toBe(false);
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
  // A document whose record cannot be read renders as it would without the check.
  const errors: unknown[][] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => { errors.push(args); };
  try {
    expect(rendersPage(await open("/events/7", { fetchDest: "document" }))).toBe(true);
  } finally {
    console.error = log;
  }
  expect(errors).toEqual([["Record page check failed for /events/7:", new Error("API unavailable")]]);
});
