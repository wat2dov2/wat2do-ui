import { test } from "next/experimental/testmode/playwright.js";
import { readFileSync } from "node:fs";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { CLUBS, Gate, VIEWPORTS, installMocks, settle } from "./campus-fixture";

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

/** A list page with its row in view, in the site's own font (another font's widths would fit other filters). */
async function openList(page: Page, path: string) {
  await page.goto(`${BASE}${path}`);
  await settle(page);
  await expect(bar(page)).toHaveAttribute("aria-busy", "false");
  await page.evaluate(() => document.fonts.ready);
  await bar(page).evaluate(row => row.scrollIntoView({ block: "center" }));
}

const openEvents = (page: Page) => openList(page, "/events");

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

/** Clubs with no, a few and many open positions. */
const HIRING = CLUBS.map((club, index) => ({ ...club, position_count: [0, 1, 2, 4, 7, 12][index % 6]! }));
const heading = (page: Page) => page.locator("[data-skeleton-key=count-heading]:visible");
const chip = (page: Page, name: string) => bar(page).getByRole("button", { name, exact: true });
/** The page lists the clubs with `minimum` open positions, and the address says so. */
async function expectClubsWith(page: Page, minimum: number) {
  await expect(heading(page)).toContainText(String(HIRING.filter(club => club.position_count >= minimum).length));
  await expect(page).toHaveURL(`${BASE}/clubs${minimum ? `?positions=${minimum}` : ""}`);
}

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`clubs are filtered by how many positions they have open (${name}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize(viewport);
      await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      await installMocks(page, next, openGates(), () => false, { clubs: HIRING });
      await openList(page, "/clubs");
      await expectClubsWith(page, 0);
      // Seen without a swipe, in the weight of the row's other chips.
      const closed = (await chip(page, "Positions").boundingBox())!;
      expect(closed.x + closed.width).toBeLessThanOrEqual((await more(page).boundingBox())!.x);
      await expect(chip(page, "Positions")).toHaveCSS("font-weight", "500");
      await picture(page, "clubs-closed");

      await chip(page, "Positions").click();
      const choices = page.getByRole("listbox", { name: "Positions", exact: true });
      await expect(choices.getByRole("option")).toHaveText(["Any open position", "3 or more positions", "5 or more positions", "10 or more positions"]);
      await expect(page.getByRole("button", { name: "Clear", exact: true })).toHaveCount(0);
      await settle(page);
      await picture(page, "clubs-open");

      await choices.getByRole("option", { name: "3 or more positions" }).click();
      await expectClubsWith(page, 3);
      await expect(page.locator("[data-club-card]:visible").first()).toContainText("12 positions");
      await expect(more(page)).toHaveText(/^1/);
      await settle(page);
      expect((await controls(page)).lines).toBe(1);
      await picture(page, "clubs-on");

      await chip(page, "3 or more positions").click();
      await settle(page);
      await picture(page, "clubs-on-open");
      await page.getByRole("button", { name: "Clear", exact: true }).click();
      await expectClubsWith(page, 0);
      await expect(chip(page, "Positions")).toBeVisible();

      await chip(page, "Positions").click();
      await choices.getByRole("option", { name: "Any open position" }).click();
      await expectClubsWith(page, 1);
      await bar(page).getByRole("button", { name: "Reset filters", exact: true }).click();
      await expectClubsWith(page, 0);
    });
  }
}

test("a link opens the clubs with enough open positions, and a reload keeps the other filters", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await installMocks(page, next, openGates(), () => false, { clubs: HIRING });
  await openList(page, "/clubs?positions=10");
  await expect(chip(page, "10 or more positions")).toBeVisible();
  await expectClubsWith(page, 10);

  await page.locator("[data-search-input]:visible").fill("club");
  await page.locator("[data-search-input]:visible").press("Enter");
  const found = HIRING.filter(club => club.position_count >= 10 && club.club_name.toLowerCase().includes("club")).length;
  await expect(heading(page)).toContainText(String(found));
  await page.reload();
  await expect(bar(page)).toHaveAttribute("aria-busy", "false");
  await expect(page.locator("[data-search-input]:visible")).toHaveValue("club");
  await expect(heading(page)).toContainText(String(found));

  // Another link starts over with what it asks for; one that asks for nothing we offer is an ordinary visit.
  await openList(page, "/clubs?positions=5");
  await expect(page.locator("[data-search-input]:visible")).toHaveValue("");
  await expectClubsWith(page, 5);
  await bar(page).getByRole("button", { name: "Reset filters", exact: true }).click();
  await openList(page, "/clubs?positions=4");
  await expectClubsWith(page, 0);

  // Nothing found: the page says so and offers the way out.
  await openList(page, "/clubs?positions=10");
  await page.locator("[data-search-input]:visible").fill("zzqqzz");
  await page.locator("[data-search-input]:visible").press("Enter");
  await expect(page.getByText("No clubs found", { exact: true })).toBeVisible();
  await settle(page);
  await picture(page, "clubs-none");
  await page.getByRole("button", { name: "Clear all filters" }).click();
  await expectClubsWith(page, 0);
});

// Right to left, and the languages that say it longest.
for (const language of ["ar", "fr", "es", "de", "el", "ml", "ta", "tr"]) {
  test(`the positions filter's words fit a phone (${language})`, async ({ page, next }) => {
    const words = (path: string) => JSON.parse(readFileSync(new URL(`../src/${path}/locales/${language}.json`, import.meta.url), "utf8"));
    const positions = words("shared").navigation.positions as string;
    const { any, clear } = words("features/clubs").clubs.positionFilter as { any: string; clear: string };
    await page.setViewportSize(VIEWPORTS.mobile);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORAGE_KEYS.LANGUAGE, language] as const);
    await installMocks(page, next, openGates(), () => false, { clubs: HIRING });
    await openList(page, "/clubs");
    await chip(page, positions).click();
    const choices = page.getByRole("listbox", { name: positions, exact: true });
    await expect(choices.getByRole("option").first()).toHaveText(any);
    await settle(page);
    const menu = (await choices.boundingBox())!;
    expect(menu.x).toBeGreaterThanOrEqual(0);
    expect(menu.x + menu.width).toBeLessThanOrEqual(VIEWPORTS.mobile.width);
    for (const option of await choices.getByRole("option").all()) {
      expect(await option.evaluate(line => line.scrollWidth - line.clientWidth)).toBe(0);
    }
    await picture(page, "open");
    await choices.getByRole("option").nth(3).click();
    await expect(page).toHaveURL(`${BASE}/clubs?positions=10`);
    await settle(page);
    await picture(page, "on");
    await bar(page).locator("[aria-haspopup=listbox]").first().click();
    await expect(page.getByRole("button", { name: clear, exact: true })).toBeVisible();
  });
}
