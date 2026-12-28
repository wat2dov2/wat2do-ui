import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { BROWSER_BAR_COLORS } from "../src/shared/lib/themeInitScript";
import { Gate, VIEWPORTS, installMocks, settle } from "./campus-fixture";

/*
 * The theme of the built site, from the first frame the browser draws: dark for
 * everyone who has not chosen, whatever their device prefers, and light for a
 * visitor who saved light. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
type Theme = keyof typeof BROWSER_BAR_COLORS;

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

/** Keeps the theme of every frame drawn once the page has a body, from the very first one. */
async function watchFrames(page: Page) {
  await page.addInitScript(() => {
    const themes: string[] = [];
    Object.assign(window, { drawnThemes: themes });
    const look = () => {
      if (document.body) themes.push(getComputedStyle(document.documentElement).colorScheme);
      requestAnimationFrame(look);
    };
    requestAnimationFrame(look);
  });
}

const drawnThemes = (page: Page) =>
  page.evaluate(() => [...new Set((window as unknown as { drawnThemes: string[] }).drawnThemes)]);

async function expectTheme(page: Page, theme: Theme) {
  await expect(page.locator("html")).toHaveCSS("color-scheme", theme);
  const browserBar = page.locator('meta[name="theme-color"]');
  await expect(browserBar).toHaveCount(1);
  await expect(browserBar).toHaveAttribute("content", BROWSER_BAR_COLORS[theme]);
}

test.use({ viewport: VIEWPORTS.desktop });

test("a light device that never chose is dark from the first frame, and the switch still decides", async ({ page, next }) => {
  await page.emulateMedia({ colorScheme: "light" });
  // What a visit before August 30, 2026 stored by itself.
  await page.addInitScript((key) => localStorage.setItem(key, JSON.stringify("light")), STORAGE_KEYS.THEME);
  await watchFrames(page);
  await installMocks(page, next, openGates(), () => false);

  const response = await page.goto(`${BASE}/events`);
  expect(await response!.text()).toMatch(/<html[^>]* class="dark /);
  await settle(page);
  await expectTheme(page, "dark");
  expect(await drawnThemes(page)).toEqual(["dark"]);
  await page.screenshot({ path: test.info().outputPath("never-chose.png") });

  await page.getByRole("button", { name: "Switch to light mode" }).click();
  await expectTheme(page, "light");
  // Moving to another page keeps the choice, and the browser's bar with it.
  await page.getByRole("link", { name: "Clubs", exact: true }).first().click();
  await expect(page).toHaveURL(/\/clubs$/);
  await settle(page);
  await expectTheme(page, "light");
});

test("a visitor who saved light never sees dark, on a dark device too", async ({ page, next }) => {
  await page.emulateMedia({ colorScheme: "dark" });
  await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: "light", url: BASE }]);
  await watchFrames(page);
  await installMocks(page, next, openGates(), () => false);

  await page.goto(`${BASE}/events`);
  await settle(page);
  await expectTheme(page, "light");
  expect(await drawnThemes(page)).toEqual(["light"]);
  await page.screenshot({ path: test.info().outputPath("saved-light.png") });
});
