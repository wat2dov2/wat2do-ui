import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { components } from "../src/shared/generated/api-types";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { mockApi } from "./api-fixture";
import { ADMIN, VIEWPORTS, cacheSignIn, installMocks, openGates, settle } from "./campus-fixture";

/*
 * The reading map in the built site: what a visit to the About page sends as it
 * is left, who is never counted, and the admin page that draws the totals. The
 * pictures it takes are kept with the run.
 */

type Report = components["schemas"]["ReadingReport"];
type ReadingMap = components["schemas"]["ReadingMapResponse"];

const BASE = "http://127.0.0.1:3000";
const SECTIONS = ["photos", "story", "features", "contact", "posters", "browse"];

function collectReports(page: Page): Report[] {
  const reports: Report[] = [];
  page.on("request", request => {
    if (request.method() === "POST" && request.url().includes("/reading-map")) reports.push(request.postDataJSON() as Report);
  });
  return reports;
}

const choose = (page: Page, choice: "accepted" | "rejected") =>
  page.context().addCookies([{ name: STORAGE_KEYS.COOKIE_CHOICE, value: choice, url: BASE }]);

/** Scrolls as a reader does: to a section, then long enough there to count as seen. */
async function read(page: Page, section: string) {
  await page.locator(`[data-reading-section=${section}]`).evaluate(element => element.scrollIntoView({ block: "center" }));
  await page.waitForTimeout(1400);
}

async function openAbout(page: Page) {
  await page.goto(`${BASE}/about`);
  await expect(page.locator("h1")).toBeVisible();
  await expect(page.locator("[data-reading-section]")).toHaveCount(SECTIONS.length);
  await page.waitForTimeout(1400);
}

const leave = async (page: Page) => {
  await page.locator("[data-reading-section=browse]").getByRole("link").first().click();
  await expect(page).toHaveURL(`${BASE}/events`);
};

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`a visit (${name})`, () => {
    test.use({ viewport });

    test("sends one report as the page is left, with nothing about the visitor", async ({ page, next }) => {
      const reports = collectReports(page);
      await choose(page, "accepted");
      await installMocks(page, next, openGates(), () => false);
      await openAbout(page);
      await read(page, "story");
      await read(page, "contact");
      expect(reports).toEqual([]);
      await leave(page);

      await expect.poll(() => reports.length).toBe(1);
      const report = reports[0]!;
      expect(Object.keys(report).sort()).toEqual(["page", "sections"]);
      expect(report.page).toBe("/about");
      expect(report.sections.map(section => section.section)).toEqual(SECTIONS);
      for (const section of report.sections) {
        expect(Object.keys(section).sort()).toEqual(["reached", "seconds", "section", "seen"]);
        expect(section.reached).toBe(true);
      }
      const of = (section: string) => report.sections.find(reading => reading.section === section)!;
      for (const section of ["photos", "story", "contact"]) {
        expect(of(section).seen, section).toBe(true);
        expect(of(section).seconds, section).toBeGreaterThanOrEqual(1);
        expect(of(section).seconds, section).toBeLessThan(30);
      }
    });

    test("says how far it got when the tab goes to the back half way", async ({ page, next }) => {
      const reports = collectReports(page);
      await choose(page, "accepted");
      await installMocks(page, next, openGates(), () => false);
      await openAbout(page);
      await page.evaluate(() => {
        Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true });
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await expect.poll(() => reports.length).toBe(1);
      const sections = reports[0]!.sections;
      expect(sections[0]).toMatchObject({ section: "photos", reached: true, seen: true });
      expect(sections.some(section => section.section === "browse")).toBe(false);
      // Closing it from there has nothing to add.
      await page.evaluate(() => window.dispatchEvent(new PageTransitionEvent("pagehide")));
      await page.waitForTimeout(500);
      expect(reports).toHaveLength(1);
    });
  });
}

test("nothing is counted without a yes to optional cookies", async ({ page, next }) => {
  const reports = collectReports(page);
  await choose(page, "rejected");
  await installMocks(page, next, openGates(), () => false);
  await openAbout(page);
  await leave(page);
  await page.waitForTimeout(1000);
  expect(reports).toEqual([]);
});

// Signed in on an earlier visit, and only remembered by the server (another school's site).
for (const cached of [true, false]) {
  test(`an admin is never counted (${cached ? "known" : "not known"} to this browser)`, async ({ page, next }) => {
    const reports = collectReports(page);
    await choose(page, "accepted");
    if (cached) await cacheSignIn(page, ADMIN);
    await installMocks(page, next, openGates(), () => false, { visitor: ADMIN });
    await openAbout(page);
    await leave(page);
    await page.waitForTimeout(1000);
    expect(reports).toEqual([]);
  });
}

const totals = (numbers: [reached: number, seen: number, seconds: number][], since: string | null): ReadingMap => ({
  since, sections: SECTIONS.map((section, index) => {
    const [reached, seen, seconds] = numbers[index]!;
    return { section, reached, seen, seconds };
  }),
});
const MAPS: Record<string, ReadingMap> = {
  full: totals([[143, 139, 1112], [121, 118, 2596], [84, 77, 1001], [52, 31, 186], [44, 24, 96], [37, 12, 24]], "2027-01-03"),
  few: totals([[9, 9, 50], [6, 5, 61], [3, 3, 12], [1, 1, 2], [1, 0, 0], [1, 1, 1]], "2027-01-03"),
  empty: totals(SECTIONS.map(() => [0, 0, 0]), null),
};

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["light", "dark"] as const) {
    test.describe(`the map (${name}, ${theme})`, () => {
      // Tall, so the picture holds the whole page.
      test.use({ viewport: { ...viewport, height: 1500 }, deviceScaleFactor: name === "mobile" ? 3 : 2 });

      test("draws every section with its numbers", async ({ page, next }) => {
        await page.emulateMedia({ colorScheme: theme });
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
        await cacheSignIn(page, ADMIN);
        await installMocks(page, next, openGates(), () => false, { visitor: ADMIN });
        let shown = "full";
        const asked: string[] = [];
        await mockApi(page, next, url => url.pathname.replace(/\/$/, "") === "/api/reading-map", request => {
          asked.push(new URL(request.url).search);
          return { json: MAPS[shown]! };
        });

        for (shown of Object.keys(MAPS)) {
          await page.goto(`${BASE}/admin/reading-map`);
          const sections = page.locator("[data-slot=reading-map-section]");
          await expect(page.getByText("Only visitors who accept optional cookies")).toBeVisible();
          await expect(sections).toHaveCount(shown === "empty" ? 0 : SECTIONS.length);
          if (shown === "full") {
            await expect(page.getByText("Visits: 143. Counting since Jan 3, 2027.")).toBeVisible();
            await expect(sections.nth(1)).toContainText("Why we built Wat2Do");
            await expect(sections.nth(1)).toContainText("83%");
            await expect(sections.nth(1)).toContainText("Stayed 1 sec or more: 118 of 143");
            await expect(sections.nth(1)).toContainText("Stayed 22 sec on average");
            await expect(sections.nth(1)).toContainText("Stopped scrolling here: 37");
            // More visits scrolled past the last section than stayed on it.
            await expect(sections.last()).toContainText("Stayed 1 sec or more: 12 of 143");
            await expect(sections.last()).toContainText("Scrolled to the end: 37");
            await expect(sections.last()).not.toContainText("Stopped scrolling");
          }
          const overflow = await page.evaluate(() => document.querySelector(".main-content-grid")!.scrollWidth - document.querySelector(".main-content-grid")!.clientWidth);
          expect(overflow).toBeLessThanOrEqual(0);
          await settle(page);
          await page.screenshot({ path: test.info().outputPath(`${shown}.png`) });
        }
        expect(new Set(asked)).toEqual(new Set(["?page=%2Fabout"]));

        shown = "full";
        await page.goto(`${BASE}/admin/reading-map`);
        await page.getByRole("combobox", { name: "Time window" }).click();
        await page.getByRole("option", { name: "Last 30 Days" }).click();
        await expect.poll(() => asked.at(-1)).toBe("?page=%2Fabout&days=30");
      });
    });
  }
}
