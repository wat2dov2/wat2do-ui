import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { Gate, OTHER_CLUBS_EXECUTIVE, VIEWPORTS, cacheSignIn, installMocks, settle, type Gates, type Visitor } from "./campus-fixture";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";

/*
 * The events page beside the 3D campus map, for the accounts the API lets try
 * it (`/users/me` `side_by_side_map`).
 *
 * On a wide window the highlights keep the page's whole width and the map
 * stands beside the list alone: below the highlights at first, then in view
 * while the list scrolls. An event opened there opens in the list's half,
 * dims nothing and stacks its poster above its details. A phone, and every
 * reader the API leaves out, keep today's page. The view a reader picked is
 * kept for the school and comes back on a reload, but it never brings the map
 * beside the list: beside it the list is always the grid, and the kept view
 * waits, untouched, for a narrower window.
 *
 * Each case also keeps a screenshot of what it checked (test-results), for a
 * person to look at; nothing compares them.
 */

const BASE = "http://127.0.0.1:3000";
/** Signed in, and listed by the API as trying the map beside the list. */
const TESTER: Visitor = { email: "tester@uwaterloo.ca", role: "user", club: null, sideBySideMap: true };

/** Opens the events page as `visitor` (signed out without one) and waits for its complete feed and their profile. */
async function openEvents(page: Page, next: NextFixture, visitor?: Visitor) {
  const gates: Gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  await installMocks(page, next, gates, () => false, { visitor });
  if (visitor) await cacheSignIn(page, visitor);
  const completeFeed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/discovery");
  const profile = visitor ? page.waitForResponse(response => new URL(response.url()).pathname === "/api/users/me") : null;
  await page.goto(`${BASE}/events`);
  await completeFeed;
  await profile;
  await settle(page);
}

/** This browser kept `view` for Waterloo's events page, as a reader who picked it on an earlier visit left it. */
async function keepView(page: Page, view: string) {
  await page.addInitScript(([key, kept]) => localStorage.setItem(key, kept), [STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: { view } })] as const);
}

/** The view this browser keeps for Waterloo's events page, or null. */
async function keptView(page: Page) {
  return page.evaluate(key => {
    const kept = JSON.parse(localStorage.getItem(key) ?? "null") as Record<string, { view?: string }> | null;
    return kept?.uwaterloo?.view ?? null;
  }, STORAGE_KEYS.EVENT_FILTERS);
}

async function box(page: Page, selector: string) {
  const found = await page.locator(selector).first().boundingBox();
  if (!found) throw new Error(`${selector} has no box`);
  return found;
}

async function screenshot(page: Page, name: string) {
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

test.describe("events page beside the campus map (desktop)", () => {
  test.use({ viewport: VIEWPORTS.desktop });

  test("the highlights keep the page's width and the map stands beside the list alone, in view while it scrolls", async ({ page, next }) => {
    await openEvents(page, next, TESTER);
    await page.locator("[data-slot=page-split]").waitFor();
    // Beside the map the list is the grid, with no view picker.
    await expect(page.getByRole("combobox", { name: "Event view" })).toHaveCount(0);
    await page.locator("main [data-event-card]").first().waitFor();

    // The highlights sit above the split, across the page; the list's header and grid are in its start half.
    await expect(page.locator("[data-slot=page-split] [data-slot=event-highlights]")).toHaveCount(0);
    await expect(page.locator("[data-slot=page-split-content] [data-slot=page-header]")).toHaveCount(1);
    await expect(page.locator("[data-slot=page-split-content] main [data-event-card]").first()).toBeVisible();
    const highlights = await box(page, "[data-slot=event-highlights]");
    const width = VIEWPORTS.desktop.width;
    expect(highlights.width).toBeGreaterThan(width * 0.9);

    // The map takes the end half, from the window's middle to its edge, and starts below the highlights.
    const aside = await box(page, "[data-slot=page-split-aside]");
    expect(Math.abs(aside.x - width / 2)).toBeLessThanOrEqual(1);
    expect(Math.abs(aside.x + aside.width - width)).toBeLessThanOrEqual(1);
    expect(aside.y).toBeGreaterThanOrEqual(highlights.y + highlights.height);
    await screenshot(page, "desktop-top");

    // Scrolled down the list, the map stays in view, filling the scroller's height beside the grid.
    const scroller = page.locator(".main-content-grid");
    await scroller.evaluate((element) => {
      const split = document.querySelector("[data-slot=page-split]")!;
      element.scrollTop += split.getBoundingClientRect().top - element.getBoundingClientRect().top + 600;
    });
    await settle(page);
    const scrollerBox = await scroller.boundingBox();
    const stuck = await box(page, "[data-slot=page-split-aside]");
    expect(Math.abs(stuck.y - scrollerBox!.y)).toBeLessThanOrEqual(1);
    expect(Math.abs(stuck.y + stuck.height - VIEWPORTS.desktop.height)).toBeLessThanOrEqual(1);
    expect((await box(page, "[data-slot=event-highlights]")).y + highlights.height).toBeLessThan(scrollerBox!.y);
    await screenshot(page, "desktop-scrolled");
  });

  test("an event opened beside the map keeps to the list's half, dims nothing and stacks its poster above its details", async ({ page, next }) => {
    await openEvents(page, next, TESTER);
    // A reader presses a card's poster in the grid beside the map.
    await page.locator("[data-slot=page-split] main [data-event-card] [data-skeleton-key=card-image]").first().click();
    await page.locator("[role=dialog] [data-slot=event-host]").waitFor();
    await settle(page);

    const width = VIEWPORTS.desktop.width;
    // No dark backdrop: the page and the map beside the drawer stay as they were.
    expect(await page.locator("[data-slot=drawer-overlay]").evaluate(element => getComputedStyle(element).backgroundColor)).toBe("rgba(0, 0, 0, 0)");
    const drawer = await box(page, "[data-slot=drawer-content]");
    expect(drawer.x).toBeGreaterThanOrEqual(-1);
    expect(drawer.x + drawer.width).toBeLessThanOrEqual(width / 2 + 1);
    await expect(page.locator("[data-slot=page-split-aside]")).toBeVisible();

    // One column: the poster, then the title under it, then the host.
    const poster = await box(page, "[role=dialog] [data-skeleton-key=event-poster]");
    const title = await box(page, "[role=dialog] [data-skeleton-key=event-title]");
    const host = await box(page, "[role=dialog] [data-slot=event-host]");
    expect(title.y).toBeGreaterThanOrEqual(poster.y + poster.height);
    expect(host.y).toBeGreaterThanOrEqual(title.y + title.height);
    await screenshot(page, "desktop-drawer");
  });

  for (const [who, visitor] of [["a signed-out reader", undefined], ["an account the API leaves out", OTHER_CLUBS_EXECUTIVE]] as const) {
    test(`${who} keeps today's page`, async ({ page, next }) => {
      await openEvents(page, next, visitor);
      await expect(page.getByRole("combobox", { name: "Event view" })).toBeVisible();
      await expect(page.locator("[data-slot=page-split]")).toHaveCount(0);
    });
  }

  for (const view of ["map", "calendar"] as const) {
    test(`a ${view} view kept on a narrower window never takes the grid's place beside the map, and stays kept`, async ({ page, next }) => {
      await keepView(page, view);
      await openEvents(page, next, TESTER);
      await page.locator("[data-slot=page-split]").waitFor();
      await expect(page.getByRole("combobox", { name: "Event view" })).toHaveCount(0);
      await page.locator("[data-slot=page-split-content] main [data-event-card]").first().waitFor();
      // The only map is the one beside the list, and no calendar takes the grid's place.
      await expect(page.locator("main [data-slot=event-view-surface]")).toHaveCount(0);
      await expect(page.locator(".rbc-calendar")).toHaveCount(0);
      expect(await keptView(page)).toBe(view);
    });
  }

  test("a reader the map beside the list leaves out gets the view they picked back on a reload, without that map", async ({ page, next }) => {
    await openEvents(page, next);
    // The page opens on the grid, which keeps nothing.
    const views = page.getByRole("combobox", { name: "Event view" });
    await expect(views).toHaveText("Grid");
    expect(await keptView(page)).toBeNull();
    await views.click();
    await page.getByRole("option", { name: "Map", exact: true }).click();
    await page.locator("main [data-slot=event-view-surface][data-view=map]").waitFor();
    expect(await keptView(page)).toBe("map");

    await page.reload();
    await expect(views).toHaveText("Map");
    await page.locator("main [data-slot=event-view-surface][data-view=map]").waitFor();
    await expect(page.locator("main [data-event-card]")).toHaveCount(0);
    await expect(page.locator("[data-slot=page-split]")).toHaveCount(0);
    // The page put the kept view back, so nothing waits hidden.
    await expect(page.locator("html")).not.toHaveAttribute("data-kept-filters");
    expect(await keptView(page)).toBe("map");
  });
});

test.describe("events page beside the campus map (mobile)", () => {
  test.use({ viewport: VIEWPORTS.mobile });

  test("a phone keeps today's page, even for an account trying the map", async ({ page, next }) => {
    await openEvents(page, next, TESTER);
    await expect(page.getByRole("combobox", { name: "Event view" })).toBeVisible();
    await expect(page.locator("[data-slot=page-split]")).toHaveCount(0);
    await screenshot(page, "mobile");
  });

  test("a phone opens on the view this browser kept, and the map never stands beside it", async ({ page, next }) => {
    await keepView(page, "map");
    await openEvents(page, next, TESTER);
    await expect(page.getByRole("combobox", { name: "Event view" })).toHaveText("Map");
    await page.locator("main [data-slot=event-view-surface][data-view=map]").waitFor();
    await expect(page.locator("[data-slot=page-split]")).toHaveCount(0);
    expect(await keptView(page)).toBe("map");
  });
});
