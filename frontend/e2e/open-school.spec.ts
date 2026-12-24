import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { CLUBS, EVENTS, Gate, VIEWPORTS, installMocks } from "./campus-fixture";

/*
 * A school whose campus events are open to everyone (`schools.campus_events_open`),
 * read signed out. Opening a school changes only what the API answers: the
 * school directory then names the hosts that are not student clubs. No live
 * school can show this before launch, and the hidden test school is not in that
 * directory, so the built site is held to it here: Clubs only until the reader
 * picks another host choice, in the server's HTML and the browser alike.
 */

const BASE = "http://127.0.0.1:3000";
/** Clubs 1 and 2 are offices and club 3 is the student union. */
const NON_CLUB_HOSTS = { campus: [1, 2], student_gov: [3] };
const NON_CLUB_IDS = [...NON_CLUB_HOSTS.campus, ...NON_CLUB_HOSTS.student_gov];
const institutionalEvents = EVENTS.filter(event => NON_CLUB_IDS.includes(event.club_id)).length;

/** The heading on screen: while the page streams, its HTML holds a hidden copy too. */
const COUNT = "[data-skeleton-key=count-heading]:visible";
const BADGE = "[data-event-card] a[data-slot=club-badge]";
const HOST_ICON = "[data-event-card] [data-slot=non-club-host]";

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

/** The ids of the hosts named on the event cards on screen. */
async function shownHosts(page: Page) {
  const links = await page.locator(BADGE).evaluateAll(badges => badges.map(badge => badge.getAttribute("href") ?? ""));
  return links.map(link => Number(link.split("/").pop()));
}

async function pickHosts(page: Page, from: string, to: string) {
  await page.getByRole("button", { name: from, exact: true }).click();
  await page.getByRole("option", { name: to, exact: true }).click();
  await expect(page.getByRole("button", { name: to, exact: true })).toBeVisible();
}

test("an open school's server HTML lists and counts the clubs' events alone", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next, openGates(), () => false, { nonClubHosts: NON_CLUB_HOSTS });
  const response = await request.get(`${BASE}/events`, {
    headers: { "next-test-proxy-port": String(_nextWorker.proxyPort), "next-test-data": test.info().testId },
  });
  expect(response.status()).toBe(200);
  const html = await response.text();
  const badges = html.match(/<a [^>]*data-slot="club-badge"[^>]*>/g) ?? [];
  const hosts = badges.map(badge => Number(/href="\/clubs\/(\d+)"/.exec(badge)?.[1]));
  expect(hosts.length).toBeGreaterThan(0);
  expect(hosts.filter(host => NON_CLUB_IDS.includes(host))).toEqual([]);
  expect(html).toContain(`>${EVENTS.length - institutionalEvents}</span>`);
});

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`open school (${name})`, () => {
    test.use({ viewport });

    test("the events page starts at Clubs only and shows the institution's when asked", async ({ page, next }) => {
      await installMocks(page, next, openGates(), () => false, { nonClubHosts: NON_CLUB_HOSTS });
      await page.goto(`${BASE}/events`);
      await expect(page.getByRole("button", { name: "Clubs only", exact: true })).toBeVisible();
      await expect(page.locator(COUNT)).toContainText(String(EVENTS.length - institutionalEvents));
      expect((await shownHosts(page)).filter(host => NON_CLUB_IDS.includes(host))).toEqual([]);
      await expect(page.locator(HOST_ICON)).toHaveCount(0);

      await pickHosts(page, "Clubs only", "Institutional only");
      await expect(page.locator(COUNT)).toContainText(String(institutionalEvents));
      await expect(page.locator(HOST_ICON).first()).toBeVisible();
      expect((await shownHosts(page)).filter(host => !NON_CLUB_IDS.includes(host))).toEqual([]);

      await pickHosts(page, "Institutional only", "Clubs and institutional");
      await expect(page.locator(COUNT)).toContainText(String(EVENTS.length));
    });

    test("the clubs page starts at Clubs only and shows the organizations when asked", async ({ page, next }) => {
      await installMocks(page, next, openGates(), () => false, { nonClubHosts: NON_CLUB_HOSTS });
      await page.goto(`${BASE}/clubs`);
      await expect(page.locator(COUNT)).toContainText(String(CLUBS.length - NON_CLUB_IDS.length));
      await pickHosts(page, "Clubs only", "Institutional only");
      await expect(page.locator("[data-club-card]")).toHaveCount(NON_CLUB_IDS.length);
    });

    test("a closed school has no host choice and lists every event", async ({ page, next }) => {
      await installMocks(page, next, openGates(), () => false);
      await page.goto(`${BASE}/events`);
      await expect(page.locator(COUNT)).toContainText(String(EVENTS.length));
      // The complete feed has replaced the first screen once every filter answers.
      await page.waitForLoadState("networkidle");
      await expect(page.getByRole("button", { name: "Clubs only", exact: true })).toHaveCount(0);
      await expect(page.locator(HOST_ICON)).toHaveCount(0);
    });
  });
}
