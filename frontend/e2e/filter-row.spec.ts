import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { Gate, installMocks, settle } from "./campus-fixture";

/*
 * The filter row at the widths readers have: it shows what fits, and More
 * filters lists the rest. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const WIDTHS = { phone: 390, tablet: 820, laptop: 1280, wide: 1920 } as const;

const bar = (page: Page) => page.locator("[data-skeleton-key=filter-bar]:visible");
const more = (page: Page) => bar(page).getByRole("button", { name: "More filters", exact: true });
const sheet = (page: Page) => page.getByRole("dialog", { name: "More filters", exact: true });
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

/** The events page with its row in view, in the site's own font (another font's widths would fit other filters). */
async function openEvents(page: Page) {
  await page.goto(`${BASE}/events`);
  await settle(page);
  await expect(bar(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => document.fonts.ready);
  await bar(page).evaluate(row => row.scrollIntoView({ block: "center" }));
}

/** Opens the sheet and waits until it has slid all the way up: a click on a moving sheet is retried, and each retry scrolls the sheet. */
async function openSheet(page: Page) {
  await more(page).click();
  await expect.poll(async () => {
    const box = await sheet(page).boundingBox();
    return box ? Math.round(box.y + box.height) : null;
  }).toBe(page.viewportSize()!.height);
}

/** The row's controls on its one line, and those wrapped off it. */
const controls = (page: Page) => bar(page).locator("[data-slot=filter-bar-control]").evaluateAll(all => {
  const shown = all.filter(control => getComputedStyle(control).visibility === "visible");
  const label = (control: Element) => control.textContent!.trim();
  return { shown: shown.map(label), moved: all.filter(control => !shown.includes(control)).map(label), lines: new Set(shown.map(control => (control as HTMLElement).offsetTop)).size };
});

/** The room between the last control the row shows and More filters. */
const gapBeforeMore = (page: Page) => bar(page).evaluate(row => {
  const line = row.querySelector("[data-slot=filter-bar-row]")!;
  const shown = [...line.querySelectorAll<HTMLElement>("[data-slot=filter-bar-control]")].filter(control => control.offsetTop < line.clientHeight);
  const button = [...row.querySelectorAll("button")].find(candidate => candidate.getAttribute("aria-label") === "More filters")!;
  return Math.round(button.getBoundingClientRect().left - shown.at(-1)!.getBoundingClientRect().right);
});

/** How far the row's clipped edges stand from its last shown control. */
const shadowRoom = (page: Page) => bar(page).locator("[data-slot=filter-bar-row]").evaluate(line => {
  const shown = [...line.querySelectorAll<HTMLElement>("[data-slot=filter-bar-control]")].filter(control => control.offsetTop < line.clientHeight);
  const edge = line.getBoundingClientRect(), last = shown.at(-1)!.getBoundingClientRect();
  return { right: Math.floor(edge.right - last.right), bottom: Math.round(edge.bottom - last.bottom) };
});

for (const [name, width] of Object.entries(WIDTHS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`the filter row shows what fits and lists the rest (${name}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize({ width, height: 900 });
      await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      await installMocks(page, next, openGates(), () => false);
      await openEvents(page);

      const { shown, moved, lines } = await controls(page);
      expect(lines).toBe(1);
      expect(shown.length).toBeGreaterThan(3);
      const box = (await more(page).boundingBox())!;
      expect(box.x + box.width).toBeLessThanOrEqual(width);
      // It follows the last filter; a phone's row slides under it instead.
      if (name === "phone") expect(box.x + box.width).toBeGreaterThan(width - 24);
      else expect(await gapBeforeMore(page)).toBeLessThanOrEqual(9);
      // The row's edge leaves the chips' shadows whole.
      if (name !== "phone") expect(await shadowRoom(page)).toEqual({ right: 6, bottom: 10 });
      // The chips and More filters stand on one line.
      const chip = (await bar(page).getByRole("button", { name: "Free food", exact: true }).boundingBox())!;
      expect(Math.round(chip.y + chip.height / 2)).toBe(Math.round(box.y + box.height / 2));
      await picture(page, "row");

      await openSheet(page);
      for (const chip of moved) await expect(sheet(page).getByRole("button", { name: chip, exact: true })).toHaveCount(1);
      await picture(page, "more-filters");
      await page.keyboard.press("Escape");
      await expect(sheet(page)).toHaveCount(0);

      // A filter on keeps the row one line and More filters where it was: the reset button's room is always there.
      await bar(page).getByRole("button", { name: "Free food", exact: true }).click();
      await expect(bar(page).getByRole("button", { name: "Reset filters", exact: true })).toBeVisible();
      await expect(more(page)).toHaveText(/^1/);
      expect((await controls(page)).lines).toBe(1);
      expect(Math.round((await more(page).boundingBox())!.x)).toBe(Math.round(box.x));
      await picture(page, "one-on");
    });
  }
}

test("the row follows the window as it changes width", async ({ page, next }) => {
  await installMocks(page, next, openGates(), () => false);
  await page.setViewportSize({ width: 1600, height: 900 });
  await openEvents(page);
  const wide = (await controls(page)).shown.length;
  await page.setViewportSize({ width: 1000, height: 900 });
  await expect.poll(async () => (await controls(page)).shown.length).toBeLessThan(wide);
  expect(await gapBeforeMore(page)).toBeLessThanOrEqual(9);
  await page.setViewportSize({ width: 1600, height: 900 });
  await expect.poll(async () => (await controls(page)).shown.length).toBe(wide);
});

test("More filters stands beside the last filter before the page wakes up", async ({ page, next }) => {
  await installMocks(page, next, openGates(), () => false);
  await page.route("**/_next/static/**/*.js*", route => route.abort());
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto(`${BASE}/events`);
  await page.evaluate(() => document.fonts.ready);
  await expect(bar(page)).toHaveAttribute("aria-busy", "true");
  await expect.poll(() => gapBeforeMore(page)).toBeLessThanOrEqual(9);
  await bar(page).evaluate(row => row.scrollIntoView({ block: "center" }));
  await picture(page, "before-waking");
});

test("the club filter finds clubs by typing and keeps every checked one", async ({ page, next }) => {
  await installMocks(page, next, openGates(), () => false);
  await page.setViewportSize({ width: 1280, height: 900 });
  await openEvents(page);
  await openSheet(page);
  const clubs = sheet(page).getByRole("listbox", { name: "Club", exact: true });
  await expect(clubs.getByRole("option").first()).toBeVisible();
  await picture(page, "clubs");
  const first = (await clubs.getByRole("option").first().locator("span").first().textContent())!;
  await sheet(page).getByRole("combobox", { name: "Search club..." }).fill(first.split(" ")[0]!.slice(0, 4));
  await expect(clubs.getByRole("option", { name: new RegExp(`^${first}`) })).toHaveCount(1);
  await clubs.getByRole("option", { name: new RegExp(`^${first}`) }).click();
  await expect(clubs.getByRole("option", { name: new RegExp(`^${first}`) })).toHaveAttribute("aria-selected", "true");
  await expect(sheet(page).getByRole("combobox", { name: "Search club..." })).toBeInViewport();
  await picture(page, "club-checked");
});
