import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { localDateTimeToUtc } from "../src/shared/utils/date";
import { mockApi } from "./api-fixture";
import { EVENTS, EXECUTIVE, VIEWPORTS, cacheSignIn, installMocks, openGates, settle } from "./campus-fixture";

/*
 * An event whose hour nobody gave is stored from its school's midnight. Every place
 * that says when it is names the day alone. The pictures are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const TORONTO = "America/Toronto";
const [dayOnly, timed, trip] = EVENTS.slice(0, 3) as [typeof EVENTS[number], typeof EVENTS[number], typeof EVENTS[number]];
const tomorrow = dayOnly.occurrences[0]!.dtstart_utc.slice(0, 10);
/** The midnight that begins a day, counted from tomorrow. */
const midnight = (days = 0) => {
  const day = new Date(Date.parse(tomorrow) + days * 86_400_000).toISOString().slice(0, 10);
  return localDateTimeToUtc(`${day}T00:00`, TORONTO);
};
const from = (event: typeof dayOnly, dtend_utc: string | null) =>
  ({ ...event, occurrences: [{ ...event.occurrences[0]!, dtstart_utc: midnight(), dtend_utc }] }) as typeof dayOnly;
/** One whose day is today. */
const ongoing = {
  ...EVENTS[3]!,
  occurrences: [{
    ...EVENTS[3]!.occurrences[0]!,
    dtstart_utc: midnight(-1), dtend_utc: null, day_ends_utc: new Date(Date.parse(midnight()) - 1000).toISOString(),
  }],
} as typeof dayOnly;
const events = [
  from(dayOnly, null),
  timed,
  from(trip, midnight(3)),
];

// The pictures are looked at close up.
test.use({ deviceScaleFactor: 2 });

const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

test.beforeEach(async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await installMocks(page, next, openGates(), () => false, { campus: { events } });
});

test("its card names the day and is as tall as any other", async ({ page }) => {
  await page.goto(`${BASE}/events`);
  const details = (id: number) => page.locator(`main article[data-event-id="${id}"]:visible [data-slot=event-card-metadata]`).first();
  await details(dayOnly.id).waitFor();
  await settle(page);
  await expect(details(dayOnly.id)).toContainText("Tomorrow");
  await expect(details(dayOnly.id).locator("[data-slot=event-card-time]")).toHaveCount(0);
  await expect(details(timed.id).locator("[data-slot=event-card-time]")).toContainText("PM");
  // Several days keep their last one.
  await expect(details(trip.id).locator("[data-slot=event-card-time]")).not.toContainText(/[AP]M/);
  const height = async (id: number) => (await details(id).boundingBox())!.height;
  expect(await height(dayOnly.id)).toBe(await height(timed.id));
  await details(dayOnly.id).evaluate((element) => element.scrollIntoView({ block: "center" }));
  await picture(page, "cards");
});

test("on its day it is listed under today, and never as live", async ({ page, next }) => {
  await installMocks(page, next, openGates(), () => false, { campus: { events: [ongoing, ...events] } });
  await page.goto(`${BASE}/events`);
  const card = page.locator(`main article[data-event-id="${ongoing.id}"]:visible`).first();
  await card.waitFor();
  await settle(page);
  await expect(card.locator("[data-slot=event-card-date]")).toHaveText("Today");
  await expect(card.getByText(/^live$/i)).toHaveCount(0);
  await picture(page, "today");
});

test("its page names the day, centred on the calendar tile", async ({ page }) => {
  await page.goto(`${BASE}/events/${dayOnly.id}`);
  const tile = page.locator("[data-slot=date-tile]:visible").first();
  await tile.waitFor();
  await settle(page);
  const day = tile.locator("xpath=following-sibling::div").getByText("Tomorrow", { exact: true });
  const middle = async (part: typeof tile) => {
    const { y, height } = (await part.boundingBox())!;
    return y + height / 2;
  };
  expect(Math.abs(await middle(day) - await middle(tile))).toBeLessThanOrEqual(1);
  await expect(page.locator("body")).not.toContainText("12:00 AM");
  await tile.evaluate((element) => element.scrollIntoView({ block: "center" }));
  await picture(page, "event-page");
});

test("the calendar keeps it above the hours", async ({ page }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await page.goto(`${BASE}/events`);
  await settle(page);
  await page.getByRole("combobox", { name: "Event view" }).click();
  await page.getByRole("option", { name: "Calendar", exact: true }).click();
  await page.locator(".events-calendar").getByRole("button", { name: "Next" }).click();
  const allDay = page.locator(".rbc-allday-cell .rbc-event");
  await expect(allDay.filter({ hasText: dayOnly.title })).toBeVisible();
  await expect(allDay.filter({ hasText: timed.title })).toHaveCount(0);
  await expect(page.locator(".rbc-time-content .rbc-event").filter({ hasText: dayOnly.title })).toHaveCount(0);
  await picture(page, "calendar");
});

test("its reminder under the bell names the day", async ({ page, next }) => {
  await cacheSignIn(page, EXECUTIVE);
  await installMocks(page, next, openGates(), () => false, { campus: { events }, visitor: EXECUTIVE });
  const reminder = (id: string, details: object) =>
    ({ id, kind: "event_reminder", event_id: 1, details, link: `${BASE}/events/1`, read: false, created_at: new Date().toISOString() });
  await mockApi(page, next, (url) => /^\/api\/notifications\/?$/.test(url.pathname), async () => ({
    json: {
      unread_count: 2,
      notifications: [
        reminder("11111111-1111-1111-1111-111111111111", { name: "Ski Trip", starts_on: "2027-01-15" }),
        reminder("22222222-2222-2222-2222-222222222222", { name: "Talk" }),
      ],
    },
  }));
  await page.goto(`${BASE}/events`);
  await page.getByRole("button", { name: /^Notifications/ }).click();
  await expect(page.getByText("Reminder: Ski Trip")).toBeVisible();
  await expect(page.getByText("Friday, January 15", { exact: true })).toBeVisible();
  await expect(page.getByText("It starts about 1 hour after this reminder.")).toHaveCount(1);
  await picture(page, "bell");
});
