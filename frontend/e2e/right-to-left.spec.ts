import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import arabicClubs from "../src/features/clubs/locales/ar.json" with { type: "json" };
import arabicShared from "../src/shared/locales/ar.json" with { type: "json" };
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { CLUBS, EVENTS, VIEWPORTS, installMocks, openGates, settle } from "./campus-fixture";

/*
 * The site in Arabic on a phone, where every line starts at the right: arrows
 * point the other way, while what clubs write in English (names, titles,
 * places, handles) still reads left to right, is cut off at its own end and
 * stands at the right. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const { mobile: PHONE } = VIEWPORTS;
const CAMPUS = { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto" };
const LONG_PLACE = "Student Life Centre, Multipurpose Room, Main Floor";
const LONG_CLUB = "Society of Undergraduate Engineers and Computer Scientists";

const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** Opens a page as a reader whose language is Arabic. */
async function openInArabic(page: Page, path: string) {
  await page.goto(`${BASE}${path}`);
  await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
  await settle(page);
}

/** Where one character of an element's text is drawn. */
const glyph = (element: Locator, character: string) => element.evaluate((root, wanted) => {
  const texts = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  while (texts.nextNode()) {
    const at = texts.currentNode.textContent!.indexOf(wanted);
    if (at < 0) continue;
    const range = document.createRange();
    range.setStart(texts.currentNode, at);
    range.setEnd(texts.currentNode, at + 1);
    const { left, right } = range.getBoundingClientRect();
    return { left, right };
  }
  throw new Error(`No "${wanted}" in "${root.textContent}"`);
}, character);

/** Every arrow on the page is mirrored, and once: a turn of its own would point it back. */
async function expectArrowsMirrored(page: Page) {
  const arrows = await page.locator(":is(.lucide-arrow-left, .lucide-arrow-right, .lucide-chevron-left, .lucide-chevron-right)").evaluateAll(all =>
    all.map(arrow => { const { transform, rotate } = getComputedStyle(arrow); return `${transform} ${rotate}`; }));
  expect(arrows.length).toBeGreaterThan(0);
  expect(new Set(arrows)).toEqual(new Set(["matrix(-1, 0, 0, 1, 0, 0) none"]));
}

/** An English line too long for its box shows its first letter and is cut off at its end. */
async function expectCutAtItsEnd(line: Locator) {
  const { left, right, cut, first } = await line.evaluate(box => {
    const { left, right } = box.getBoundingClientRect();
    return { left, right, cut: box.scrollWidth > box.clientWidth, first: box.textContent![0]! };
  });
  expect(cut).toBe(true);
  const start = await glyph(line, first);
  expect(start.left).toBeGreaterThanOrEqual(left - 1);
  expect(start.right).toBeLessThan((left + right) / 2);
}

/** An English title stands at the right edge of its box, with its closing "!" after its first letter. */
async function expectTitleAtTheRight(title: Locator) {
  const { text, box, first } = await title.evaluate(root => {
    const range = document.createRange();
    range.selectNodeContents(root);
    return { text: range.getBoundingClientRect().right, box: root.getBoundingClientRect().right, first: root.textContent![0]! };
  });
  expect(Math.abs(text - box)).toBeLessThanOrEqual(2);
  expect((await glyph(title, "!")).left).toBeGreaterThan((await glyph(title, first)).left);
}

/** The footer's band covers the phone from edge to edge. */
async function expectFooterFillsThePhone(page: Page) {
  const footer = page.locator("[data-slot=site-footer]");
  await footer.evaluate(element => element.scrollIntoView());
  const band = (await footer.locator("[data-slot=page-bleed]").boundingBox())!;
  expect(Math.abs(band.x)).toBeLessThanOrEqual(1);
  expect(Math.abs(band.width - PHONE.width)).toBeLessThanOrEqual(1);
  const handle = footer.getByRole("link", { name: /^@/ });
  expect((await glyph(handle, "@")).left).toBeLessThan((await glyph(handle, "w")).left);
}

/** The filter row's first chip has its arrow after its words, and the count chip its sign before its number. */
async function expectChipsRead(page: Page) {
  const bar = page.locator("[data-skeleton-key=filter-bar]:visible");
  await expect(bar).toHaveAttribute("aria-busy", "false");
  const select = bar.getByRole("combobox").first();
  const [words, arrow] = await Promise.all([
    select.locator("[data-slot=select-value]").boundingBox(),
    select.locator(".lucide-chevron-down").boundingBox(),
  ]);
  expect(arrow!.x + arrow!.width).toBeLessThanOrEqual(words!.x);
  // Measured where it stands: a phone's row keeps the chips it has no room for, unseen.
  const count = bar.locator("[dir=ltr]").filter({ hasText: /^>0$/ });
  expect((await glyph(count, ">")).left).toBeLessThan((await glyph(count, "0")).left);
}

test.beforeEach(async ({ page, next }) => {
  await page.setViewportSize(PHONE);
  await page.addInitScript(key => localStorage.setItem(key, JSON.stringify("ar")), STORAGE_KEYS.LANGUAGE);
  await installMocks(page, next, openGates(), () => false, {
    campus: { ...CAMPUS, events: EVENTS.map(event => ({ ...event, title: `${event.title}!`, location: LONG_PLACE, club: LONG_CLUB })) },
    clubs: CLUBS.map(club => ({ ...club, club_name: `${club.club_name}!` })),
  });
});

test("the events page reads from the right", async ({ page }) => {
  await openInArabic(page, "/events");
  await expectArrowsMirrored(page);
  await expectChipsRead(page);
  const card = page.locator("[data-slot=event-card-content-frame]:visible").first();
  await expectTitleAtTheRight(card.getByRole("heading"));
  await expectCutAtItsEnd(card.locator("[data-slot=event-card-location] > span"));
  await expectCutAtItsEnd(page.locator("[data-slot=club-badge]:visible [dir=auto]").first());
  await picture(page, "events");
  await card.scrollIntoViewIfNeeded();
  await picture(page, "events-cards");
});

test("an event's page reads from the right", async ({ page }) => {
  await openInArabic(page, "/events/1");
  await expectArrowsMirrored(page);
  const back = (await page.locator("[data-slot=page-back]:visible").boundingBox())!;
  expect(back.x + back.width).toBeGreaterThan(PHONE.width - 24);
  await expectTitleAtTheRight(page.getByRole("heading", { level: 1 }));
  await picture(page, "event");
  await expectFooterFillsThePhone(page);
});

test("the clubs page reads from the right", async ({ page }) => {
  await openInArabic(page, "/clubs");
  await expectChipsRead(page);
  // 140 clubs: Arabic has a word of its own for a count that ends in 11 to 99.
  await expect(page.locator("[data-skeleton-key=count-label]:visible")).toHaveText(arabicClubs.clubs.clubLabel_many);
  const card = page.locator("[data-club-card]:visible").first();
  await expectTitleAtTheRight(card.getByRole("heading"));
  const handle = card.locator("[data-slot=club-card-handle]");
  expect((await glyph(handle, "@")).left).toBeLessThan((await glyph(handle, "c")).left);
  await picture(page, "clubs");
  await expectFooterFillsThePhone(page);
  await picture(page, "clubs-footer");
});

test("the data policy's cookie choice stands at the right, Reject first", async ({ page }) => {
  await openInArabic(page, "/data-policy");
  const { label, reject, accept } = arabicShared.cookieChoice;
  const choice = page.getByRole("group", { name: label });
  await choice.evaluate(element => element.scrollIntoView({ block: "center" }));
  await choice.getByRole("button", { name: accept }).click();
  await expect(choice.getByRole("button", { name: accept })).toHaveAttribute("aria-pressed", "true");
  const [whole, first, second] = await Promise.all([
    choice.boundingBox(),
    choice.getByRole("button", { name: reject }).boundingBox(),
    choice.getByRole("button", { name: accept }).boundingBox(),
  ]);
  expect(first!.x).toBeGreaterThan(second!.x);
  expect(Math.abs(first!.x + first!.width - whole!.x - whole!.width)).toBeLessThanOrEqual(1);
  await picture(page, "cookie-choice");
});

test("the about page's photos go on to the left", async ({ page }) => {
  await openInArabic(page, "/about");
  await expectArrowsMirrored(page);
  const photos = page.getByRole("region").filter({ has: page.locator(".lucide-chevron-left") });
  const next = photos.getByRole("button").filter({ has: page.locator(".lucide-chevron-right") });
  const previous = photos.getByRole("button").filter({ has: page.locator(".lucide-chevron-left") });
  expect((await next.boundingBox())!.x).toBeLessThan((await previous.boundingBox())!.x);
  await picture(page, "about");

  // The keys go the way the arrows point.
  const place = photos.locator("[aria-live=polite]");
  const first = (await place.textContent())!;
  await next.press("ArrowLeft");
  await expect(place).not.toHaveText(first);
  await previous.click();
  await expect(place).toHaveText(first);
  await expectFooterFillsThePhone(page);
});
