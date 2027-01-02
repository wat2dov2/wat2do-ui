import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, Gate, VIEWPORTS, expectNothingCutOff, installMocks, openGates, settle } from "./campus-fixture";

/*
 * The cards of what Wat2Do does, on the About page: one big and five small,
 * each with a small picture of it. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
/** A school without a 3D campus map. */
const NO_MAP = { slug: "houston", name: "University of Houston", timezone: "America/Chicago", events: EVENTS.map(event => ({ ...event, school: "houston" })) };

const SIZES = { ...VIEWPORTS, narrow: { width: 360, height: 800 }, tablet: { width: 768, height: 1024 }, laptop: { width: 1024, height: 768 } } as const;
const LOOKS = [
  ...(Object.keys(SIZES) as (keyof typeof SIZES)[]).map(size => ({ size, theme: "dark", language: "en" })),
  ...(["mobile", "desktop"] as const).flatMap(size => [{ size, theme: "light", language: "en" }, { size, theme: "dark", language: "ar" }]),
];

const features = (page: Page) => page.locator("[data-slot=section]").filter({ has: page.locator("[data-slot=section-title]") }).first();
const cardBoxes = (page: Page) => features(page).locator("[data-slot=card]").evaluateAll(cards =>
  cards.map(card => { const { width, height } = card.getBoundingClientRect(); return { width: Math.round(width), height: Math.round(height) }; }));

async function showCards(page: Page) {
  await features(page).evaluate(element => element.scrollIntoView({ block: "start" }));
  await settle(page);
}

for (const { size, theme, language } of LOOKS) {
  test(`the About cards show what Wat2Do does (${size}, ${theme}, ${language})`, async ({ page, next }) => {
    await page.setViewportSize(SIZES[size]);
    await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEYS.LANGUAGE, language] as const);
    await installMocks(page, next, openGates(), () => false);
    await page.goto(`${BASE}/about`);
    await expect(page.locator("html")).toHaveAttribute("dir", language === "ar" ? "rtl" : "ltr");
    await showCards(page);

    const scene = features(page).locator("[data-slot=campus-scene]");
    await expect(scene).toHaveAttribute("data-ready", "");
    await expect(features(page).locator("h3").filter({ visible: true }).first()).toBeVisible();
    await expect(features(page).getByRole("heading", { level: 3 })).toHaveCount(6);
    await expectNothingCutOff(page);

    // The names on the map stand clear of the list and the month over it.
    const covered = await scene.evaluate(map => {
      const panels = [...map.parentElement!.querySelectorAll("[data-elevation]")].map(panel => panel.getBoundingClientRect()).filter(({ width }) => width > 0);
      const frame = map.getBoundingClientRect();
      const names = [...map.querySelectorAll("text")].map(name => ({ name: name.textContent, box: name.getBoundingClientRect() }));
      return {
        names: names.length,
        covered: names.filter(({ box }) => box.left < frame.left || box.right > frame.right || box.top < frame.top
          || panels.some(panel => box.left < panel.right && box.right > panel.left && box.top < panel.bottom && box.bottom > panel.top)).map(({ name }) => name),
      };
    });
    expect(covered.names).toBeGreaterThan(0);
    expect(covered.covered).toEqual([]);
    await features(page).screenshot({ path: test.info().outputPath("about-cards.png") });
  });
}

for (const size of ["mobile", "desktop"] as const) {
  test(`a school without a campus map shows its list and its month (${size})`, async ({ page, next }) => {
    await page.setViewportSize(SIZES[size]);
    await installMocks(page, next, openGates(), () => false, { campus: NO_MAP });
    await page.goto("http://houston.wat2do.localhost:3000/about");
    await showCards(page);
    await expect(features(page).locator("[data-slot=campus-scene]")).toHaveCount(0);
    await expect(features(page).locator("[data-slot=calendar]")).toBeVisible();
    await expectNothingCutOff(page);
    await features(page).screenshot({ path: test.info().outputPath("about-cards.png") });
  });

  test(`the About cards keep their size as the school's data arrives (${size})`, async ({ page, next }) => {
    await page.setViewportSize(SIZES[size]);
    const gates = { data: new Gate(), late: openGates().late };
    await installMocks(page, next, gates, path => path === "/events");
    await page.goto(`${BASE}/about`, { waitUntil: "commit" });
    await expect(features(page).locator("[data-slot=skeleton]").first()).toBeAttached();
    await page.evaluate(() => document.fonts.ready);
    const loading = await cardBoxes(page);
    await features(page).screenshot({ path: test.info().outputPath("about-cards-loading.png") });
    gates.data.open();
    await expect(features(page).locator("[data-slot=skeleton]")).toHaveCount(0);
    await showCards(page);
    expect(await cardBoxes(page)).toEqual(loading);
  });
}
