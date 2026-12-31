import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import {
  EVENTS, EXECUTIVE, VIEWPORTS, asPreviewAccount, cacheSignIn, expectNothingCutOff, installMocks, openGates, settle, withFilter, type Visitor,
} from "./campus-fixture";
import { CAREER_EVENTS, CAREER_POSITIONS, CareerTier, paidPlan } from "./career-tier-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * Wat's Next in the built site: the offer, the members' list, the company data
 * page and Billing, all of it only for the preview account. The pictures it
 * takes are kept with the run, to be looked at.
 */

const BASE = "http://127.0.0.1:3000";
const SCREENS = { mobile: VIEWPORTS.mobile, desktop: { width: 1280, height: 800 } };
const STUDENT: Visitor = { ...EXECUTIVE, name: "Alex Chen" };
const CAMPUS = { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto" };
const BILLING = `${BASE}/profile?tab=billing`;

const countHeading = (page: Page) => page.locator("[data-skeleton-key=count-heading]:visible");
const cards = (page: Page) => page.getByRole("listitem").filter({ has: page.locator("[data-slot=event-card-note]") });
const joinButton = (page: Page) => page.getByRole("button", { name: "Join for $5 a month" }).first();
/** The bar's link, or the one in a phone's menu. */
const navigationEntry = (page: Page) => page.getByRole("link", { name: "Wat's Next", exact: true });

async function picture(page: Page, name: string) {
  await settle(page);
  await expectNothingCutOff(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** The whole page in one picture: the screen is made as tall as what it scrolls through. */
async function wholePage(page: Page, name: string) {
  const { width, height } = page.viewportSize()!;
  const more = await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollHeight - scroller.clientHeight);
  await page.setViewportSize({ width, height: height + more });
  await picture(page, name);
  await page.setViewportSize({ width, height });
}

/** Waterloo with a few networking events, for this visitor or for nobody in particular. */
async function visit(page: Page, next: NextFixture, visitor: Visitor | null, tier: CareerTier) {
  if (visitor) await cacheSignIn(page, visitor);
  await installMocks(page, next, openGates(), () => false, {
    visitor: visitor ?? undefined,
    directory: SCHOOL_DIRECTORY,
    campus: { ...CAMPUS, events: EVENTS.map((event) => ({ ...event, employers_on_campus: event.id % 6 === 0 })) },
  });
  await tier.install(page, next);
}

/** The one account that sees the tier. */
async function open(page: Page, next: NextFixture, path: string, set: Partial<CareerTier> = {}) {
  const tier = Object.assign(new CareerTier(), set);
  await asPreviewAccount(page, STUDENT.email);
  await visit(page, next, STUDENT, tier);
  // Renewing the sign-in takes a while on a real page load, longer than recognising the account.
  await page.route("**/api/auth/refresh", async (route) => {
    await new Promise((resolve) => setTimeout(resolve, 300));
    await route.fallback();
  });
  await page.goto(`${BASE}${path}`);
  return tier;
}

for (const [size, viewport] of Object.entries(SCREENS)) {
  for (const theme of ["light", "dark"] as const) {
    test.describe(`Wat's Next (${size}, ${theme})`, () => {
      test.use({ viewport });

      test.beforeEach(async ({ page }) => {
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      });

      test("someone who has not joined sees the price, three events and how many more there are", async ({ page, next }) => {
        await open(page, next, "/next");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Every career event worth showing up to.");
        await expect(page.getByText(`plus the online and open ones at ${SCHOOL_DIRECTORY.length - 1} others. It's just $5 a month.`)).toBeVisible();
        await expect(page.getByText("Test mode", { exact: true })).toBeVisible();
        await expect(joinButton(page)).toBeInViewport();
        await picture(page, "offer");

        await expect(countHeading(page)).toContainText(`${CAREER_EVENTS.length} career events`);
        await expect(cards(page)).toHaveCount(3);
        await expect(page.getByText(`${CAREER_EVENTS.length - 3} more`, { exact: true })).toBeVisible();
        await expect(page.getByText("With Shopify, Cohere, Wealthsimple")).toBeVisible();
        // A field nobody posted about has no chip.
        await expect(page.getByRole("button", { name: /^MCAT prep/ })).toHaveCount(0);
        await wholePage(page, "offer-whole");
      });

      test("joining leads through the payment to the welcome", async ({ page, next }) => {
        const tier = await open(page, next, "/next", { confirmsAfter: 1 });
        await page.getByText("$12 a term").click();
        // The button under the list follows the plan picked at the top.
        await expect(page.getByRole("button", { name: /^Join for/ })).toHaveText(["Join for $12 a term", "Join for $12 a term"]);
        await page.getByRole("button", { name: "Join for $12 a term" }).last().click();
        await expect(page.getByText("Confirming your payment. This takes a few seconds.")).toBeVisible();
        await picture(page, "confirming");
        await expect(page.getByRole("heading", { name: "You're in, Alex." })).toBeVisible();
        await expect(page).toHaveURL(`${BASE}/next`);
        // What was locked a moment ago is open, with nothing left to join.
        await expect(cards(page).nth(4)).toBeVisible();
        await expect(page.locator("[data-slot=locked-cards]")).toHaveCount(0);
        await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
        await picture(page, "welcome");
        expect(tier.membership?.plan).toBe("term");
      });

      test("a member browses events and positions, and finds a way back from an empty field", async ({ page, next }) => {
        await open(page, next, "/next", { membership: paidPlan("month") });
        await expect(countHeading(page)).toContainText(`${CAREER_EVENTS.length} career events`);
        await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
        await expect(page.getByRole("link", { name: "Billing" })).toBeVisible();
        await picture(page, "member");

        // The second page comes by itself, and the last ones say to ask first.
        await expect(async () => {
          await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight));
          await expect(cards(page)).toHaveCount(CAREER_EVENTS.length, { timeout: 1000 });
        }).toPass();
        await expect(cards(page).getByRole("button", { name: "Ask the club if you're from another school" })).toHaveCount(6);
        await expect(cards(page).getByRole("button", { name: "Open to any school" })).toHaveCount(6);
        await cards(page).last().scrollIntoViewIfNeeded();
        await picture(page, "member-other-schools");
        // The header covers the cards that pass under it.
        const header = (await page.locator("[data-slot=page-header]").boundingBox())!;
        expect(await page.evaluate(({ x, y }) =>
          document.elementFromPoint(x, y)?.closest("[data-slot=page-header]") !== null,
        { x: header.x + header.width / 2, y: header.y + header.height - 4 })).toBe(true);

        // Opened, it says in words which school it is at, whether others can come and who else will be there.
        await page.getByRole("button", { name: "Event: Firm Tour and Networking" }).last().click({ position: { x: 60, y: 60 } });
        const drawer = page.getByRole("dialog");
        await expect(drawer.getByText("McGill University")).toBeVisible();
        await expect(drawer.getByText("Ask the club if you're from another school")).toBeVisible();
        await expect(drawer.getByText("With Osler")).toBeVisible();
        await drawer.getByText("With Osler").scrollIntoViewIfNeeded();
        await picture(page, "member-open-event");
        await page.keyboard.press("Escape");
        await expect(drawer).toHaveCount(0);

        await withFilter(page, "Online", (chip) => chip.click());
        await withFilter(page, "Medicine", (chip) => chip.click());
        await expect(page.getByText("Nothing here right now")).toBeVisible();
        await picture(page, "empty-field");
        await page.locator("[data-slot=empty-state]").getByRole("button", { name: "Clear all filters" }).click();
        await expect(countHeading(page)).toContainText(`${CAREER_EVENTS.length} career events`);

        await page.getByRole("tab", { name: "Positions" }).click();
        await expect(countHeading(page)).toContainText(`${CAREER_POSITIONS.length} career positions`);
        await expect(cards(page)).toHaveCount(CAREER_POSITIONS.length);
        await picture(page, "positions");
        await page.getByRole("button", { name: new RegExp(`^View ${CAREER_POSITIONS[3]!.title}`) }).click({ position: { x: 60, y: 60 } });
        await expect(drawer.getByText("University of British Columbia")).toBeVisible();
        const closes = new Date(CAREER_POSITIONS[3]!.closes_on!).toLocaleDateString("en", { dateStyle: "medium", timeZone: "UTC" });
        await expect(drawer.getByText(closes)).toBeVisible();
        await drawer.getByText(closes).scrollIntoViewIfNeeded();
        await picture(page, "position-open");
      });

      test("the company page shows a real record and leads to a key", async ({ page, next }) => {
        await open(page, next, "/next/data");
        await expect(page.getByRole("heading", { level: 1 })).toHaveText("Campus career events, as data.");
        await expect(page.getByText('"Winter Hackathon"')).toBeVisible();
        await wholePage(page, "data");
        await page.getByRole("button", { name: "Get a key for $99 a month" }).click();
        await expect(page.getByText("You're in. Make your first key and you can start.")).toBeVisible();
        await picture(page, "data-joined");
        await page.getByRole("link", { name: "Manage your keys" }).click();
        await expect(page.getByRole("heading", { name: "API keys" })).toBeVisible();
      });

      test("Billing shows the plan, and cancels and resumes it", async ({ page, next }) => {
        const tier = await open(page, next, "/profile?tab=billing", { membership: paidPlan("month") });
        await expect(page.getByText(/^Next payment: .*5\.00 on /)).toBeVisible();
        await expect(page.getByText("Visa ending in 4242")).toBeVisible();
        await expect(page.getByRole("link", { name: "Receipt" })).toHaveCount(2);
        await wholePage(page, "billing");

        await page.getByRole("button", { name: "Cancel plan" }).click();
        const dialog = page.getByRole("dialog", { name: "Cancel Wat's Next?" });
        await expect(dialog.getByText(/^You keep it until /)).toBeVisible();
        await picture(page, "billing-cancel");
        await dialog.getByRole("button", { name: "Cancel plan" }).click();
        await expect(page.getByText(/^You have it until .* You won't be charged again\.$/)).toBeVisible();
        await expect(page.getByText(/^Next payment/)).toHaveCount(0);
        await wholePage(page, "billing-cancelled");

        await page.getByRole("button", { name: "Resume plan" }).click();
        await expect(page.getByText(/^Next payment/)).toBeVisible();
        expect(tier.asked).toEqual(expect.arrayContaining(["POST /premium/billing/cancel", "POST /premium/billing/resume"]));
      });

      test("Billing without a plan, and after a payment that failed", async ({ page, next }) => {
        const tier = await open(page, next, "/profile?tab=billing");
        await expect(page.getByText("No plan yet")).toBeVisible();
        await picture(page, "billing-no-plan");

        tier.membership = paidPlan("month", { status: "past_due" });
        await page.reload();
        await expect(page.getByText("Your last payment didn't go through. Change your card to keep your plan.")).toBeVisible();
        await picture(page, "billing-payment-failed");
        await page.getByRole("button", { name: "Change card" }).click();
        await expect.poll(() => tier.asked).toContain("POST /premium/billing/portal");
        await expect(page).toHaveURL(BILLING);
      });

      test("a company sees a new key once", async ({ page, next }) => {
        await open(page, next, "/profile?tab=billing", {
          company: paidPlan("company"),
          keys: [{ id: "key-0", last4: "9f3c", created_at: new Date().toISOString(), requests_this_month: 1204 }],
        });
        await expect(page.getByText("1,204 of 50,000 requests this month", { exact: false })).toBeVisible();
        await page.getByRole("button", { name: "New key" }).click();
        await expect(page.getByText("w2d_7pQx2mVd9sKr4TzaLw8Yc3Hn6BfEa81d")).toBeVisible();
        await wholePage(page, "company-new-key");

        await page.reload();
        await expect(page.getByText("Ending in a81d")).toBeVisible();
        await expect(page.getByText(/^w2d_/)).toHaveCount(0);
        await page.getByRole("button", { name: "Delete the key ending in a81d" }).click();
        await page.getByRole("button", { name: "Delete", exact: true }).click();
        await expect(page.getByText("Ending in a81d")).toHaveCount(0);
        await expect(page.getByText("Ending in 9f3c")).toBeVisible();
      });

      test("the events page points to it only while it shows networking events", async ({ page, next }) => {
        await open(page, next, "/events");
        await expect(countHeading(page)).toBeVisible();
        const pointer = page.locator("[data-slot=career-pointer]");
        await expect(pointer).toHaveCount(0);
        await withFilter(page, "Networking events", (chip) => chip.click());
        await expect(pointer).toBeVisible();
        await picture(page, "events-page");
        await pointer.getByRole("link", { name: "Take a look" }).click();
        await expect(page).toHaveURL(`${BASE}/next`);
      });

      test("its entry is in the navigation", async ({ page, next }) => {
        await open(page, next, "/clubs");
        if (size === "mobile") await page.getByRole("button", { name: "Open navigation menu" }).click();
        await expect(navigationEntry(page)).toBeVisible();
        await picture(page, "navigation");
        await navigationEntry(page).click();
        await expect(page).toHaveURL(`${BASE}/next`);
      });

      for (const { who, visitor, preview } of [
        { who: "a visitor", visitor: null, preview: false },
        { who: "another account", visitor: EXECUTIVE, preview: false },
        { who: "an account the server turns away", visitor: EXECUTIVE, preview: true },
      ]) {
        test(`${who} finds no trace of it`, async ({ page, next }) => {
          const tier = Object.assign(new CareerTier(), { offered: false });
          if (preview) await asPreviewAccount(page, EXECUTIVE.email);
          await visit(page, next, visitor, tier);

          for (const path of ["/next", "/next/data"]) {
            const response = await page.goto(`${BASE}${path}`);
            // CloudFront keeps this HTML for everybody.
            expect(await response!.text()).not.toMatch(/Wat(?:'|&#x27;)s Next/);
            await expect(page.getByText("This page does not exist.")).toBeVisible();
            await expect(page).not.toHaveTitle(/Next/);
          }
          await picture(page, "not-found");

          await page.goto(`${BASE}/events`);
          await withFilter(page, "Networking events", (chip) => chip.click());
          await settle(page);
          await expect(page.locator("[data-slot=career-pointer]")).toHaveCount(0);
          if (visitor) {
            await page.goto(BILLING);
            await expect(page.getByRole("tab", { name: "Appearance" })).toBeVisible();
            await settle(page);
            await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
          }
          if (size === "mobile") await page.getByRole("button", { name: "Open navigation menu" }).click();
          await expect(page.getByRole("link", { name: "Clubs", exact: true }).first()).toBeVisible();
          await expect(navigationEntry(page)).toHaveCount(0);

          // Nobody else's page even asks.
          if (preview) expect(new Set(tier.asked)).toEqual(new Set(["GET /premium"]));
          else expect(tier.asked).toEqual([]);
        });
      }
    });
  }
}
