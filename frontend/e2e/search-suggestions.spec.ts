import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { CLUBS, EVENTS, Gate, POSITIONS, VIEWPORTS, installMocks, openGates, settle } from "./campus-fixture";

/*
 * The list under the search box of the events, positions and clubs pages: what
 * matches from the first letter on, and a few worth a look before one. Only
 * the preview account has it (`useQuickUi`). The pictures it takes are kept
 * with the run.
 */

const BASE = "http://127.0.0.1:3000";
const DAY_MS = 86_400_000;

/** The school's calendar day `days` from now. */
const day = (days: number) => new Intl.DateTimeFormat("en-CA", { timeZone: "America/Toronto" }).format(Date.now() + days * DAY_MS);

/** One title each, two of them featured. The first eight clubs run two of them, the other eight one. */
const events = EVENTS.slice(0, 24).map((event, index) => ({
  ...event, title: index < 16 ? event.title : `Week 2: ${event.title}`, featured: event.id === 8 || event.id === 12,
}));

/** One name each; club 5 has no picture and nobody has sorted it into a category. */
const clubs = CLUBS.slice(0, 16).map((club) => (club.id === 5 ? { ...club, categories: [], logo_url: "" } : club));

/** Four with a deadline, one of them closed, one with no poster. */
function makePositions() {
  const deadlines: Record<number, string> = { 4: day(9), 7: day(1), 13: day(0), 36: day(-5) };
  return POSITIONS.map((position) => ({
    ...position,
    ...(deadlines[position.id] ? { deadline_date: deadlines[position.id] } : {}),
    ...(position.id === 4 ? { source_image_url: "" } : {}),
  }));
}

const box = (page: Page) => page.locator("[data-search-input]:visible");
const list = (page: Page, name: string) => page.getByRole("listbox", { name, exact: true });
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** Counts the browser's reads of the school's events. */
function countEventReads(page: Page) {
  let reads = 0;
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.pathname === "/api/discovery" && url.searchParams.get("resource") === "events") reads += 1;
  });
  return () => reads;
}

interface OpenOptions extends NonNullable<Parameters<typeof installMocks>[4]> {
  theme?: "dark" | "light";
  quickUi?: boolean;
}

async function open(page: Page, next: Parameters<typeof installMocks>[1], path: string, { theme = "dark", quickUi = true, ...options }: OpenOptions = {}) {
  await page.context().addCookies([
    { name: STORAGE_KEYS.THEME, value: theme, url: BASE },
    ...(quickUi ? [{ name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE }] : []),
  ]);
  await installMocks(page, next, openGates(), () => false, {
    campus: { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto", events }, clubs, positions: makePositions(), ...options,
  });
  await page.goto(`${BASE}${path}`);
  await settle(page);
  // The list has loaded once the box tells screen readers about it.
  if (quickUi) await expect(box(page)).toHaveAttribute("role", "combobox");
  await box(page).evaluate((input) => input.scrollIntoView({ block: "center" }));
  // Cards that come into view slide up into their place first.
  await settle(page);
}

/** Where the box and the cards under it stand. */
const places = (page: Page, card: string) => page.evaluate((selector) =>
  [...document.querySelectorAll("[data-skeleton-key=search], [data-skeleton-key=filter-bar]"), ...[...document.querySelectorAll(selector)].slice(0, 6)]
    .map((element) => { const { x, y, width, height } = element.getBoundingClientRect(); return [x, y, width, height].map(Math.round); }), card);

interface ListPage {
  path: string;
  card: string;
  starters: { heading: string; titles: string[] };
  /** What is typed, and the titles it finds first. */
  typed: string;
  finds: string[];
  /** What a row says under a title it shows. */
  lines: [string, RegExp][];
  /** What opens when `finds[0]` is picked. */
  opened: (page: Page) => Locator | RegExp;
}

const PAGES: Record<string, ListPage> = {
  events: {
    path: "/events",
    card: "main [data-event-card]",
    starters: { heading: "Featured", titles: [EVENTS[7]!.title, EVENTS[11]!.title] },
    typed: "ch",
    finds: ["Chess Club Weekly Blitz Tournament"],
    lines: [["Chess Club Weekly Blitz Tournament", /Climbing Club/]],
    opened: (page) => page.getByRole("dialog").getByText("Chess Club Weekly Blitz Tournament").first(),
  },
  positions: {
    path: "/positions",
    card: "[data-slot=position-card-image]",
    starters: { heading: "Next deadlines", titles: ["Photographer", "Marketing Lead", "Treasurer"] },
    typed: "treas",
    finds: ["Treasurer"],
    lines: [["Treasurer", /^Treasurer.*Dance Club/]],
    opened: (page) => page.getByRole("dialog").getByText("Treasurer").first(),
  },
  clubs: {
    path: "/clubs",
    card: "[data-club-card]",
    // Clubs 1 to 8 have more events to come than the rest, which have listed more so far.
    starters: { heading: "Most upcoming events", titles: ["Bubble Tea Appreciation Society", "UW Robotics Team", "Photography Club"] },
    typed: "c",
    finds: ["Climbing Club", "Chess Club"],
    lines: [["Climbing Club", /Environment/], ["Chess Club", /@club_5/]],
    opened: () => /\/clubs\/15$/,
  },
};

for (const [name, { path, card, starters, typed, finds, lines, opened }] of Object.entries(PAGES)) {
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    for (const theme of ["dark", "light"] as const) {
      test(`the ${name} search box suggests as the reader types (${size}, ${theme})`, async ({ page, next }) => {
        await page.setViewportSize(viewport);
        await open(page, next, path, { theme });
        const before = await places(page, card);

        await box(page).click();
        const first = list(page, starters.heading);
        await expect(first.getByRole("option").locator("[data-slot=item-title]")).toHaveText(starters.titles);
        await expect(page.getByText(starters.heading, { exact: true }).last()).toBeVisible();
        await settle(page);
        // The list lies over the page: nothing under it moves.
        expect(await places(page, card)).toEqual(before);
        await picture(page, "before-typing");

        await page.keyboard.type(typed);
        const found = list(page, "Suggestions");
        const titles = found.getByRole("option").locator("[data-slot=item-title]");
        await expect(titles.first()).toHaveText(finds[0]!);
        expect((await titles.allTextContents()).slice(0, finds.length)).toEqual(finds);
        expect(await titles.count()).toBeLessThanOrEqual(6);
        for (const [title, line] of lines) await expect(found.getByRole("option").filter({ hasText: title }).first()).toHaveText(line);
        // A name in the list is no bolder than any other menu's.
        expect(await titles.first().evaluate((title) => getComputedStyle(title).fontWeight)).toBe("500");
        const shown = (await found.boundingBox())!;
        expect(shown.x).toBeGreaterThanOrEqual(0);
        expect(shown.x + shown.width).toBeLessThanOrEqual(viewport.width);
        await settle(page);
        await picture(page, "typed");

        // Escape closes it and keeps the box; an arrow key opens it again and picks.
        await page.keyboard.press("Escape");
        await expect(found).toHaveCount(0);
        await expect(box(page)).toBeFocused();
        await expect(box(page)).toHaveValue(typed);
        await expect(box(page)).toHaveAttribute("aria-expanded", "false");
        await page.keyboard.press("ArrowDown");
        await page.keyboard.press("ArrowDown");
        await expect(found.getByRole("option").first()).toHaveAttribute("aria-selected", "true");
        await expect(box(page)).toHaveAttribute("aria-activedescendant", (await found.getByRole("option").first().getAttribute("id"))!);
        await page.keyboard.press("Enter");
        const target = opened(page);
        if (target instanceof RegExp) await expect(page).toHaveURL(target);
        else await expect(target).toBeVisible();
        await expect(found).toHaveCount(0);
      });
    }
  }

  test(`a click opens what the ${name} search box suggests, and Enter still searches the page`, async ({ page, next }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await open(page, next, path);
    const count = async () => parseInt((await page.locator("[data-skeleton-key=count-heading]:visible").textContent())!, 10);
    const all = await count();
    await box(page).click();
    await page.keyboard.type(finds[0]!);
    const found = list(page, "Suggestions");
    await expect(found).toBeVisible();
    await page.keyboard.press("Enter");
    await expect(found).toHaveCount(0);
    await expect.poll(count).toBeLessThan(all);
    await expect(page.locator(card).first()).toBeVisible();
    await expect(box(page)).toHaveValue(finds[0]!);

    await box(page).press("ArrowDown");
    await found.getByRole("option").first().click();
    const target = opened(page);
    if (target instanceof RegExp) return expect(page).toHaveURL(target);
    await expect(target).toBeVisible();
    // Closing it leaves the page as it was, the list closed.
    await page.keyboard.press("Escape");
    await expect(page.getByRole("dialog")).toHaveCount(0);
    await expect(found).toHaveCount(0);
  });

  test(`everyone else's ${name} search box has no list`, async ({ page, next }) => {
    await page.setViewportSize(VIEWPORTS.desktop);
    await open(page, next, path, { quickUi: false });
    await box(page).click();
    await page.keyboard.type(typed);
    await settle(page);
    await expect(page.getByRole("listbox")).toHaveCount(0);
    await expect(box(page)).not.toHaveAttribute("role", "combobox");
  });
}

test("closed positions are suggested only while the page lists the past ones", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  await open(page, next, "/positions");
  const words = list(page, "Suggestions").getByRole("option");
  await box(page).fill("dance");
  await expect(words.first()).toBeVisible();
  await expect(words.filter({ hasText: "Closed" })).toHaveCount(0);

  await page.keyboard.press("Escape");
  await page.getByRole("button", { name: "More filters", exact: true }).click();
  await page.getByRole("switch", { name: "Past positions", exact: true }).click();
  await page.keyboard.press("Escape");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await box(page).fill("dance");
  await expect(words).toHaveCount(1);
  await expect(words).toHaveText(/Closed .*Dance Club/);
  await settle(page);
  await picture(page, "past");
});

test("the clubs page reads the school's events once, when its box is first used", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  const reads = countEventReads(page);
  const gate = new Gate();
  await page.route((url) => url.pathname === "/api/discovery" && url.searchParams.get("resource") === "events", async (route) => {
    await gate.opened;
    // Next's test proxy, routed on the context, still adds its headers.
    await route.fallback();
  });
  await open(page, next, "/clubs");
  expect(reads()).toBe(0);

  // While they are on their way nothing shows or moves, and typing finds clubs all the same.
  const before = await places(page, "[data-club-card]");
  await box(page).click();
  await expect.poll(reads).toBe(1);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await page.keyboard.type("chess");
  await expect(list(page, "Suggestions").getByRole("option")).toHaveCount(1);
  await box(page).fill("");
  await expect(page.getByRole("listbox")).toHaveCount(0);
  expect(await places(page, "[data-club-card]")).toEqual(before);

  // Left by then, the box does not open its list over the page.
  await box(page).blur();
  const answered = page.waitForResponse((response) => new URL(response.url()).pathname === "/api/discovery");
  gate.open();
  await answered;
  await settle(page);
  await expect(page.getByRole("listbox")).toHaveCount(0);
  await box(page).click();
  await expect(list(page, "Most upcoming events")).toBeVisible();
  expect(reads()).toBe(1);
});

test("a visit that already holds the school's events reads nothing for the clubs search box", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  const reads = countEventReads(page);
  await open(page, next, "/events");
  await expect.poll(reads).toBe(1);
  await page.getByRole("navigation", { name: "Primary navigation" }).getByRole("link", { name: "Clubs", exact: true }).click();
  await expect(page).toHaveURL(/\/clubs$/);
  await expect(page.locator("[data-club-card]").first()).toBeVisible();
  await box(page).click();
  await expect(list(page, "Most upcoming events")).toBeVisible();
  expect(reads()).toBe(1);
});

test("the clubs search box keeps to the reader's host choice", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.desktop);
  // Club 8, with the most to come, is the university's own.
  await open(page, next, "/clubs", { nonClubHosts: { campus: [8] } });
  await box(page).click();
  const starters = list(page, "Most upcoming events").getByRole("option").locator("[data-slot=item-title]");
  await expect(starters).toHaveText(["UW Robotics Team", "Photography Club", "Chess Club"]);
  await page.keyboard.type("bubble");
  await expect(page.getByRole("listbox")).toHaveCount(0);

  await page.getByRole("button", { name: "Clubs only", exact: true }).click();
  await page.getByRole("option", { name: "Clubs and university", exact: true }).click();
  await box(page).fill("bubble t");
  await expect(list(page, "Suggestions").getByRole("option")).toHaveText([/Bubble Tea Appreciation Society/]);
});
