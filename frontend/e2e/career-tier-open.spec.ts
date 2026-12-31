import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { EXECUTIVE, settle } from "./campus-fixture";
import { mockApi } from "./api-fixture";
import {
  BASE, BILLING, CareerTier, LOOKS, NAME, PAGE, QUESTION, STUDENT,
  answer, cards, countHeading, expectNoIndex, fieldCount, openMenu, paidPlan, picture, tierLink, visit, wearTheme, wholePage,
} from "./career-tier-fixture";

/*
 * The career tier in a site built with `open` in `premium.json` set to true:
 * somebody signed out reads it, and joins it once they have an account. Only
 * for that build; `career-tier.spec.ts` has the site as it is while closed.
 */

async function openTier(page: Page, next: NextFixture, path: string, visitor: typeof STUDENT | null = null, set: Partial<CareerTier> = {}) {
  const tier = Object.assign(new CareerTier(), { open: true }, set);
  await visit(page, next, visitor, tier);
  const response = await page.goto(`${BASE}${path}`);
  return { tier, html: await response!.text() };
}

for (const { size, viewport, theme } of LOOKS) {
  test.describe(`The open career tier (${size}, ${theme})`, () => {
    test.use({ viewport });
    test.beforeEach(({ page }) => wearTheme(page, theme));

    test("somebody signed out reads it from the first paint", async ({ page, next }) => {
      const { tier, html } = await openTier(page, next, `${PAGE}?from=lsat-discord&for=law`);
      expect(html).toContain(QUESTION);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
      await expect(page).toHaveTitle(`${NAME} | Wat2Do`);
      await expectNoIndex(page);
      await expect(answer(page, "Lawyer")).toBeChecked();
      // They have no school, so nothing is at theirs.
      await expect(fieldCount(page)).toHaveText("1 law event you can go to");
      await expect(cards(page)).toHaveCount(3);
      await wholePage(page, "signed-out");
      expect(tier.visits).toEqual(["lsat-discord"]);
    });

    test("somebody signed out reads the data page and the landing page's section", async ({ page, next }) => {
      const { html } = await openTier(page, next, "/data");
      expect(html).toContain("Campus events as data");
      await expect(page.getByText('"Winter Hackathon"')).toBeVisible();
      await expectNoIndex(page);
      await picture(page, "signed-out-data");

      await page.goto(`${BASE}/landing`);
      const band = page.locator("section").filter({ has: page.getByRole("heading", { name: QUESTION }) });
      await expect(band.getByRole("link", { name: "Consultant" })).toBeVisible();
      await openMenu(page, size);
      await expect(tierLink(page)).toBeVisible();
      if (size === "mobile") await page.keyboard.press("Escape");
      await band.evaluate((section) => section.scrollIntoView({ block: "center" }));
      await picture(page, "signed-out-landing");

      await page.goto(`${BASE}/events`);
      await openMenu(page, size);
      await expect(page.getByRole("link", { name: "Clubs", exact: true }).first()).toBeVisible();
      await settle(page);
      await expect(page.getByText(NAME)).toHaveCount(0);
    });
  });
}

test.describe("Joining the open career tier signed out", () => {
  test.use({ viewport: { width: 1280, height: 800 } });

  /** Nobody is signed in until the emailed code is typed; from then on it is the student. */
  async function signsIn(page: Page, next: NextFixture, tier: CareerTier) {
    let signedIn = false;
    const session = { access_token: "token", token_type: "bearer", expires_in: 900, user_id: "auth-1", school: "uwaterloo", onboarding_required: false };
    const answers = (path: string, respond: () => { status?: number; json: unknown }) => mockApi(page, next, (url) => url.pathname === `/api${path}`, respond);
    await answers("/auth/send-otp", () => ({ json: { message: "sent" } }));
    await answers("/auth/verify-otp", () => {
      signedIn = true;
      return { json: session };
    });
    await answers("/auth/refresh", () => (signedIn ? { json: session } : { status: 401, json: { detail: "Not authenticated" } }));
    await answers("/users/me", () => (signedIn ? { json: {
      id: "user-1", email: STUDENT.email, full_name: STUDENT.name, avatar_url: null, faculty: null, school: "uwaterloo", interests: [], is_first_year: false,
      role: "user", payout_email: null, promoter_tos_accepted_at: null, promoter_tos_version: null, campus_events: false, ...tier.plans(),
    } } : { status: 401, json: { detail: "Not authenticated" } }));
  }

  /** Opens the page signed out. The server's HTML has its buttons already, and a press counts once the browser's code stands behind them. */
  async function arrive(page: Page, next: NextFixture, path: string, set: Partial<CareerTier> = {}) {
    const { tier } = await openTier(page, next, path, null, set);
    await signsIn(page, next, tier);
    const join = page.getByRole("button", { name: /^Join for/ }).first();
    await expect.poll(() => join.evaluate((button) => Object.keys(button).some((key) => key.startsWith("__reactProps")))).toBe(true);
    return tier;
  }

  async function typeCode(page: Page) {
    const popup = page.getByRole("dialog");
    await popup.getByRole("textbox", { name: "Email address" }).fill(STUDENT.email);
    await popup.getByRole("button", { name: "Continue", exact: true }).click();
    await popup.getByRole("textbox", { name: "Verification code", exact: true }).fill("123456");
  }

  test("asks for an account, then goes on to the payment with the same plan, field and link", async ({ page, next }) => {
    const tier = await arrive(page, next, `${PAGE}?from=lsat-discord&for=law`);
    await page.getByRole("radio", { name: /^By the term/ }).check({ force: true });
    await page.getByRole("button", { name: "Join for $12 a term" }).last().click();
    await typeCode(page);
    await expect(page.getByRole("heading", { name: "You're in, Alex." })).toBeVisible();
    await expect(countHeading(page)).toHaveText("7 career events");
    expect(tier.checkouts).toEqual([{ plan: "term", from: "lsat-discord" }]);
    expect(tier.visits).toEqual(["lsat-discord"]);
  });

  test("somebody who turns out to be a member is not charged again", async ({ page, next }) => {
    const tier = await arrive(page, next, PAGE, { membership: paidPlan("month") });
    await page.getByRole("button", { name: "Join for $5 a month" }).first().click();
    await typeCode(page);
    await expect(page.getByRole("link", { name: "Billing" })).toBeVisible();
    await settle(page);
    expect(tier.checkouts).toEqual([]);
  });

  test("an account without a plan finds Billing by its address only", async ({ page, next }) => {
    await openTier(page, next, "/profile?tab=billing", EXECUTIVE);
    await expect(page.getByText("No plan yet")).toBeVisible();
    await expect(page).toHaveURL(BILLING);
    await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
  });

  test("no sitemap lists its pages", async ({ page, next }) => {
    await openTier(page, next, "/landing");
    const sitemap = await page.request.get(`${BASE}/sitemap.xml`);
    expect(await sitemap.text()).not.toMatch(new RegExp(`${PAGE}|/data<`));
  });
});
