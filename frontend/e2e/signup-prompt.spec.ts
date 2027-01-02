import { readFileSync } from "node:fs";
import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, Gate, VIEWPORTS, installMocks, settle } from "./campus-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * The sign-up popup in the built site, opened by following a club signed out:
 * what it says about Instagram and the story behind it. The pictures it takes
 * are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const ONLY = "We are the only event platform scraping social media every day at University of Waterloo";

const popup = (page: Page) => page.getByRole("dialog", { name: ONLY });
const claim = (page: Page) => popup(page).getByRole("button", { name: ONLY });
const story = (page: Page) => page.getByRole("tooltip");
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

/** The words of one part of the site, in one language. */
const words = (part: string, language: string) =>
  JSON.parse(readFileSync(new URL(`../src/features/${part}/locales/${language}.json`, import.meta.url), "utf8"));

const POSTED = EVENTS.map((event, index) => ({ ...event, ig_handle: ["uw.outersclub", "waterloo_snowboard_club", "uwfencing"][index % 3]! }));

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`the sign-up popup says we scrape Instagram and tells the story (${name}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize(viewport);
      await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      await installMocks(page, next, openGates(), () => false, {
        campus: { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto", events: POSTED },
        directory: SCHOOL_DIRECTORY,
      });
      await page.goto(`${BASE}/clubs`);
      await settle(page);
      await page.getByRole("button", { name: /^Follow/ }).first().click();

      await expect(popup(page)).toBeVisible();
      await settle(page);
      // It opens on what it is for, with the story closed.
      await expect(story(page)).toHaveCount(0);
      await expect(popup(page).getByText("uw.outersclub")).toBeVisible();
      // All of it is on screen, and nothing is wider than the popup.
      const box = (await popup(page).boundingBox())!;
      expect(box.y).toBeGreaterThanOrEqual(0);
      expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);
      expect(await popup(page).evaluate(dialog => dialog.scrollWidth - dialog.clientWidth)).toBe(0);
      await picture(page, "popup");

      await claim(page).click();
      const told = page.locator("[data-slot=tooltip-content]");
      await expect(told).toContainText("15,300 Instagram profiles and 184 campus websites");
      await expect(told).toContainText("$180 a month for just 1 school");
      await expect(told).toContainText(`$10 a month in electricity for ${SCHOOL_DIRECTORY.length} schools`);
      await expect(told).toContainText("Everything is paid for by our co-op income.");
      const card = (await told.boundingBox())!;
      expect(card.x).toBeGreaterThanOrEqual(0);
      expect(card.y).toBeGreaterThanOrEqual(0);
      expect(card.x + card.width).toBeLessThanOrEqual(viewport.width);
      // Long to read, so a tap keeps it up past the moment a label shows for.
      await page.mouse.move(1, 1);
      await claim(page).click();
      await page.waitForTimeout(2500);
      await expect(told).toBeVisible();
      await picture(page, "story");
    });
  }
}

// The longest stories, the tallest letters and a language read from the right.
for (const language of ["fr", "id", "el", "ht", "ml", "ta", "ar"]) {
  test(`the whole story fits a phone in ${language}`, async ({ page, next }) => {
    const { width, height } = VIEWPORTS.mobile;
    await page.setViewportSize({ width, height });
    await page.addInitScript(([key, value]) => localStorage.setItem(key!, JSON.stringify(value)), [STORAGE_KEYS.LANGUAGE, language]);
    await installMocks(page, next, openGates(), () => false, {
      campus: { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto", events: POSTED },
      directory: SCHOOL_DIRECTORY,
    });
    await page.goto(`${BASE}/clubs`);
    await settle(page);
    await page.getByRole("button", { name: words("clubs", language).clubs.save }).first().click();

    await page.getByRole("dialog").locator("button.cursor-help").click();
    const card = page.locator("[data-slot=tooltip-content]");
    await expect(card).toContainText(words("auth", language).auth.signupPrompt.story.money);
    await settle(page);
    const box = (await card.boundingBox())!;
    expect(box.x).toBeGreaterThanOrEqual(0);
    expect(box.y).toBeGreaterThanOrEqual(0);
    expect(box.x + box.width).toBeLessThanOrEqual(width);
    expect(box.y + box.height).toBeLessThanOrEqual(height);
    await picture(page, `story-${language}`);
  });
}
