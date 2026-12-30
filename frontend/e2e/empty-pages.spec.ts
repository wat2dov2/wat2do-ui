import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { mockApi } from "./api-fixture";
import { CLUBS, EVENTS, EXECUTIVE, Gate, VIEWPORTS, cacheSignIn, installMocks, settle } from "./campus-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * Every page that can have nothing on it, on the built site: the goose, and the
 * ways out. The pictures it takes are kept with the run, to be looked at.
 */

const BASE = "http://127.0.0.1:3000";
/** A subdomain no school has. Chromium opens every *.localhost name on this machine. */
const campusUrl = (subdomain: string) => `http://${subdomain}.wat2do.localhost:3000`;
const GOOSE = "/images/goose-kicking-rock.svg";
const NOTHING = "zzqqzz";
const DAY_MS = 86_400_000;

const daysFromNow = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
const position = (id: number, title: string, fields: object) => ({
  id, title, description: "Plan and run our weekly events, work with sponsors and lead a team of volunteers through the term.",
  position_type: (["executive", "committee", "volunteer", "staff", "internship"] as const)[id % 5], requirements: ["Two terms on campus"],
  commitment: "4 hours a week", compensation: null, is_paid: null, location: "SLC", contact_email: null, deadline_date: null, deadline_at: null,
  club_id: (id % 16) + 1, club_name: CLUBS[id % 16]!.club_name, club_logo_url: "https://media.skeleton.test/logo.png", cohosts: [],
  source_url: "https://instagram.com/p/example", source_image_url: `https://media.skeleton.test/poster-${id % 4}.png`,
  is_active: true, added_at: daysFromNow(-20), announced_at: daysFromNow(-20), updated_at: daysFromNow(-20), school: "uwaterloo", ...fields,
});
const OPEN_POSITIONS = Array.from({ length: 12 }, (_, index) =>
  position(index + 1, ["VP Events", "Marketing Lead", "Photographer"][index % 3]!, { deadline_date: daysFromNow(4 + index).slice(0, 10) }));
const PAST_POSITIONS = [
  // Filled before its deadline, and just posted, so it must not call itself new.
  position(500, "Webmaster", { is_active: false, deadline_date: daysFromNow(9).slice(0, 10), added_at: daysFromNow(-1), announced_at: daysFromNow(-1) }),
  ...Array.from({ length: 58 }, (_, index) =>
    position(501 + index, ["Treasurer", "First Year Representative", "Logistics Lead"][index % 3]!, { deadline_date: daysFromNow(-2 - index).slice(0, 10) })),
  position(600, "General Member", { added_at: daysFromNow(-200), announced_at: daysFromNow(-200) }),
];

function paginated(items: object[]) {
  return { items, total: items.length, page: 1, page_size: 100, total_pages: 1, latest_added_position: null };
}

/** What these pages ask beyond the campus's own API: every school, positions that have closed, and no tickets. */
function answer(url: URL): object | undefined {
  const path = url.pathname.replace(/^\/api(?=\/)/, "").replace(/\/$/, "");
  if (path === "/schools") return SCHOOL_DIRECTORY;
  if (path === "/tickets/mine") return [];
  if (path !== "/positions" || url.searchParams.has("club_id")) return undefined;
  const search = url.searchParams.get("search")?.toLowerCase();
  const listed = url.searchParams.get("include_closed") === "true" ? [...OPEN_POSITIONS, ...PAST_POSITIONS] : OPEN_POSITIONS;
  return paginated(listed.filter((item) => !search || item.title.toLowerCase().includes(search)));
}

async function open(page: Page, next: NextFixture, theme: "light" | "dark", options: Parameters<typeof installMocks>[4] = {}) {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  await page.emulateMedia({ colorScheme: theme });
  await page.context().addCookies([BASE, campusUrl("sdfdsf"), campusUrl("waterlo")].map((url) => ({ name: STORAGE_KEYS.THEME, value: theme, url })));
  await installMocks(page, next, gates, () => false, options);
  // Asked before the campus's own answers, which take the rest.
  await mockApi(page, next, (url) => url.pathname.startsWith("/api/") && answer(url) !== undefined, (request) => ({ json: answer(new URL(request.url)) }));
}

async function picture(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** The goose is drawn at its size for the screen, is skipped by screen readers, and nothing runs off the side. */
async function expectGoose(page: Page, width: number) {
  const goose = page.locator("[data-slot=empty-state-goose]:visible");
  await expect(goose).toHaveCount(1);
  await expect(goose).toHaveAttribute("alt", "");
  await expect.poll(() => goose.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
  // Once the panel it may be in has finished opening.
  await expect.poll(async () => Math.round((await goose.boundingBox())!.width)).toBe(width);
  await expectNothingCutOff(page);
}

async function expectNothingCutOff(page: Page) {
  expect(await page.evaluate(() => {
    const scroller = document.querySelector(".main-content-grid") ?? document.documentElement;
    return scroller.scrollWidth - scroller.clientWidth;
  })).toBeLessThanOrEqual(0);
}

async function search(page: Page, text: string) {
  const box = page.locator("[data-search-input]:visible");
  await box.fill(text);
  await box.press("Enter");
}

const count = (page: Page) => page.locator("[data-skeleton-key=count-heading]:visible");
const cards = (page: Page) => page.locator("[data-slot=form-grid][data-columns=tiles] a");
const names = (links: Locator) => links.locator("[data-slot=item-title]").allTextContents();

for (const theme of ["light", "dark"] as const) {
  for (const [size, viewport] of Object.entries(VIEWPORTS)) {
    const gooseWidth = size === "mobile" ? 144 : 176;

    test.describe(`${size}, ${theme}`, () => {
      test.use({ viewport });

      test("events with no result", async ({ page, next }) => {
        const asked: string[] = [];
        page.on("request", (request) => asked.push(new URL(request.url()).pathname));
        await open(page, next, theme);
        await page.goto(`${BASE}/events`);
        await expect(count(page)).toContainText(String(EVENTS.length));
        await page.waitForLoadState("networkidle");
        // The drawing costs a page with events nothing.
        expect(asked).not.toContain(GOOSE);
        await search(page, NOTHING);
        await expectGoose(page, gooseWidth);
        await expect(page.getByRole("button", { name: "See past events" })).toBeVisible();
        await picture(page, "events");
        await page.getByRole("button", { name: "Clear all filters" }).click();
        await expect(count(page)).toContainText(String(EVENTS.length));
      });

      test("clubs with no result", async ({ page, next }) => {
        await open(page, next, theme);
        await page.goto(`${BASE}/clubs`);
        await expect(count(page)).toContainText(String(CLUBS.length));
        await search(page, NOTHING);
        await expectGoose(page, gooseWidth);
        await picture(page, "clubs");
        await page.getByRole("button", { name: "Clear all filters" }).click();
        await expect(count(page)).toContainText(String(CLUBS.length));
        await expect(page.locator("[data-search-input]:visible")).toHaveValue("");
      });

      test("positions with no result, and the past ones", async ({ page, next }) => {
        await open(page, next, theme);
        await page.goto(`${BASE}/positions`);
        await expect(count(page)).toContainText(`${OPEN_POSITIONS.length} positions`);
        await picture(page, "positions-open");
        await search(page, NOTHING);
        await expectGoose(page, gooseWidth);
        await picture(page, "positions");
        await page.getByRole("button", { name: "Clear all filters" }).click();
        await expect(count(page)).toContainText(`${OPEN_POSITIONS.length} positions`);
        await expect(page.locator("[data-search-input]:visible")).toHaveValue("");

        // Only a closed role is called this, so the way to the past ones finds it.
        await search(page, "treasurer");
        await expectGoose(page, gooseWidth);
        await page.getByRole("button", { name: "See past positions" }).click();
        await expect(count(page)).toContainText("20 past positions");
        await search(page, NOTHING);
        await expectGoose(page, gooseWidth);
        await expect(page.getByText("No past positions found")).toBeVisible();
        await expect(page.getByRole("button", { name: "See past positions" })).toHaveCount(0);
        await picture(page, "positions-past-none");
        await page.getByRole("button", { name: "Clear all filters" }).click();
        await expect(count(page)).toContainText(`${OPEN_POSITIONS.length} positions`);

        // The way to them is a switch behind More filters, not a chip of its own.
        const moreFilters = page.getByRole("button", { name: "More filters", exact: true });
        const past = page.getByRole("dialog", { name: "More filters" }).getByRole("switch", { name: "Past positions", exact: true });
        await expect(page.getByRole("button", { name: "Past positions", exact: true })).toHaveCount(0);
        await moreFilters.click();
        await expect(past).not.toBeChecked();
        await past.click();
        await expect(past).toBeChecked();
        await picture(page, "positions-more-filters");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);
        await expect(count(page)).toContainText(`${PAST_POSITIONS.length} past positions`);
        // Every card says it is closed, and none says it is new or due.
        const list = page.locator("[data-slot=position-card-image]");
        await expect(list.first()).toContainText("Closed");
        for (const card of await list.all()) await expect(card).toContainText("Closed");
        await expect(list.getByText(/^(New|Updated|Due )/)).toHaveCount(0);
        await picture(page, "positions-past");
        // A long history is all there by its end.
        await expect(async () => {
          await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight));
          expect(await list.count()).toBe(PAST_POSITIONS.length);
        }).toPass();
        await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, 0));

        // The list already read answers another role type: nothing loads, so nothing moves.
        const reads: string[] = [];
        page.on("request", (request) => {
          if (new URL(request.url()).searchParams.get("include_closed") === "true") reads.push(request.url());
        });
        const executive = page.getByRole("button", { name: "Executive", exact: true });
        for (const pressed of ["true", "false"]) {
          await executive.click();
          await expect(executive).toHaveAttribute("aria-pressed", pressed);
          await expect(count(page)).toContainText("past position");
        }
        expect(reads).toEqual([]);

        await page.getByRole("button", { name: /^View Treasurer/ }).first().click();
        await expect(page.getByRole("dialog").getByText(/^Closed /).first()).toBeVisible();
        await picture(page, "positions-past-drawer");
        await page.keyboard.press("Escape");
        await expect(page.getByRole("dialog")).toHaveCount(0);

        // A reload comes back to them, and the switch leads back to the open ones.
        await page.reload();
        await expect(count(page)).toContainText(`${PAST_POSITIONS.length} past positions`);
        await moreFilters.click();
        await expect(past).toBeChecked();
        await past.click();
        await page.keyboard.press("Escape");
        await expect(count(page)).toContainText(`${OPEN_POSITIONS.length} positions`);
        await expect(count(page)).not.toContainText("past");
      });

      test("an address with no page", async ({ page, next }) => {
        await open(page, next, theme);
        expect((await page.goto(`${BASE}/sdfdsf`))!.status()).toBe(404);
        await expectGoose(page, gooseWidth);
        await expect(page.getByRole("link", { name: "Browse events" })).toBeVisible();
        await expect(page.getByRole("link", { name: "Browse clubs" })).toBeVisible();
        await picture(page, "not-found");
      });

      test("an unknown campus lists every school, and finds one", async ({ page, next }) => {
        await open(page, next, theme);
        expect((await page.goto(`${campusUrl("sdfdsf")}/events`))!.status()).toBe(404);
        await expectGoose(page, gooseWidth);
        await expect(page.getByText('There is no school at "sdfdsf".')).toBeVisible();
        await expect(cards(page)).toHaveCount(SCHOOL_DIRECTORY.length);
        await picture(page, "campus");
        // Cards of one height, whatever their names' lengths.
        const heights = await cards(page).evaluateAll((links) => links.map((link) => Math.round(link.getBoundingClientRect().height)));
        expect(new Set(heights).size).toBe(1);
        await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, 420));
        await picture(page, "campus-scrolled");
        await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, 0));

        const box = page.locator("[data-search-input]");
        await box.pressSequentially("uoft");
        await expect(cards(page)).toHaveCount(3);
        expect(await names(cards(page))).toEqual(["University of Toronto Mississauga", "University of Toronto Scarborough", "University of Toronto St. George"]);
        await picture(page, "campus-search");
        await box.fill("ryerson");
        await expect(cards(page)).toHaveCount(1);
        await expect(cards(page)).toHaveAttribute("href", "https://tmu.wat2do.io/events");
        await picture(page, "campus-one");

        await box.fill(NOTHING);
        await expect(cards(page)).toHaveCount(0);
        await expect(page.getByRole("status").filter({ hasText: "No school found." })).toBeVisible();
        await picture(page, "campus-none");
        await page.getByRole("status").getByRole("button", { name: "Clear search" }).click();
        await expect(cards(page)).toHaveCount(SCHOOL_DIRECTORY.length);

        // By keyboard: type, step to the card, and open it.
        await page.route("https://uwaterloo.wat2do.io/**", (route) => route.fulfill({ contentType: "text/html", body: "Waterloo's events" }));
        await box.fill("uw");
        const first = cards(page).first();
        await expect(first).toHaveAttribute("href", "https://uwaterloo.wat2do.io/events");
        await box.focus();
        await expect(async () => {
          await page.keyboard.press("Tab");
          await expect(first).toBeFocused({ timeout: 100 });
        }).toPass();
        await picture(page, "campus-keyboard");
        await page.keyboard.press("Enter");
        await expect(page).toHaveURL("https://uwaterloo.wat2do.io/events");
      });

      test("a mistyped campus puts the one it meant first", async ({ page, next }) => {
        await open(page, next, theme);
        await page.goto(`${campusUrl("waterlo")}/events`);
        // The page streams in, so for a moment the hidden copy and the shown one are both there.
        await expect(page.getByText("Did you mean University of Waterloo?").filter({ visible: true })).toBeVisible();
        await expect(cards(page)).toHaveCount(SCHOOL_DIRECTORY.length);
        await expect(cards(page).locator("[data-slot=item-title]").first()).toHaveText("University of Waterloo");
        if (size === "mobile") await page.setViewportSize({ width: 360, height: 780 });
        await expectNothingCutOff(page);
        await picture(page, "campus-close");
      });

      test("no tickets and no notifications", async ({ page, next }) => {
        await cacheSignIn(page, EXECUTIVE);
        await open(page, next, theme, { visitor: EXECUTIVE });
        await page.goto(`${BASE}/tickets`);
        await expectGoose(page, gooseWidth);
        await picture(page, "tickets");
        await page.goto(`${BASE}/events`);
        await expect(count(page)).toContainText(String(EVENTS.length));
        await page.getByRole("button", { name: "Notifications" }).first().click();
        await expectGoose(page, gooseWidth);
        await picture(page, "notifications");
      });
    });
  }
}
