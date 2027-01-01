import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import arabic from "../src/features/premium/locales/ar.json" with { type: "json" };
import german from "../src/features/premium/locales/de.json" with { type: "json" };
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EXECUTIVE, Gate, asPreviewAccount, settle, withFilter } from "./campus-fixture";
import {
  BASE, BILLING, CAREER_EVENTS, CAREER_POSITIONS, CareerTier, LOOKS, NAME, PAGE, QUESTION, STUDENT, TRACES,
  answer, cards, countHeading, expectNoIndex, fieldCount, openMenu, paidPlan, payment, picture, tierLink, visit, wearTheme, wholePage,
} from "./career-tier-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * The career tier in the built site while it is closed: its page, the members'
 * list, the data page, the landing page's section and Billing, all of it only
 * for the preview account. The pictures it takes are kept with the run, to be
 * looked at. `career-tier-open.spec.ts` has the site with the switch open.
 */

const inDays = (days: number) => new Date(Date.now() + days * 86_400_000).toISOString();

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

for (const { size, viewport, theme } of LOOKS) {
  test.describe(`The career tier (${size}, ${theme})`, () => {
    test.use({ viewport });
    test.beforeEach(({ page }) => wearTheme(page, theme));

    test("asks what offer you are after, shows what is coming up, then the price", async ({ page, next }) => {
      await open(page, next, PAGE);
      await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
      await expect(page.getByText(`${NAME} adds the career events at ${SCHOOL_DIRECTORY.length - 1} others that you can go to.`)).toBeVisible();
      await expect(page).toHaveTitle(`${NAME} | Wat2Do`);
      await expectNoIndex(page);
      // Medicine has one event, too few to be an answer.
      await expect(page.getByRole("radiogroup", { name: QUESTION }).getByRole("radio")).toHaveCount(6);
      await expect(answer(page, "Doctor")).toHaveCount(0);
      await expect(page.getByRole("radio", { checked: true })).toHaveCount(1); // The plan's.
      await expect(fieldCount(page)).toContainText("career events you can go to");
      await picture(page, "nothing-chosen");

      await expect(cards(page)).toHaveCount(3);
      await expect(page.getByText(`${CAREER_EVENTS.length - 3} more`, { exact: true })).toBeVisible();
      await expect(page.getByText("With Shopify, Cohere, Wealthsimple")).toBeVisible();
      await wholePage(page, "nothing-chosen-whole");
    });

    test("changes the list in place with the answer", async ({ page, next }) => {
      const tier = await open(page, next, `${PAGE}?from=lsat-discord&for=tech`);
      await expect(answer(page, "Software engineer")).toBeChecked();
      // Two at school, one that says who may come, six online, and none left to ask about.
      await expect(fieldCount(page)).toHaveText("8 tech events you can go to");
      await expect(page.getByText("1 at your school, 6 online, 1 at other schools open to anyone")).toBeVisible();
      await expect(page.getByText(/don't say who can come, so ask the club first\.$/).filter({ visible: true })).toHaveCount(0);
      await expect(page.getByText("5 more", { exact: true })).toBeVisible();
      await wholePage(page, "tech-chosen");
      expect(tier.visits).toEqual(["lsat-discord"]);

      const before = (await cards(page).first().boundingBox())!;
      await answer(page, "Lawyer").check({ force: true });
      await expect(fieldCount(page)).toHaveText("1 law event you can go to");
      await expect(page.getByText("6 more at other schools don't say who can come, so ask the club first.").filter({ visible: true })).toHaveCount(1);
      await expect(cards(page).first()).toContainText("LSAT Study Hour");
      expect((await cards(page).first().boundingBox())!.y).toBe(before.y);
      // A reload stays with the new answer, whatever the link said.
      await page.reload();
      await expect(answer(page, "Lawyer")).toBeChecked();
      await picture(page, "law-chosen");
    });

    test("joining leads through the payment to the welcome, and the list opens on their field", async ({ page, next }) => {
      const tier = await open(page, next, `${PAGE}?for=tech`, { confirmsAfter: 1 });
      await page.getByRole("radio", { name: /^By the term/ }).check({ force: true });
      // The big prices say whose dollars they are.
      await expect(page.getByText(/^CAD (a month|for 4 months)$/)).toHaveCount(2);
      // Both buttons name the plan that was picked.
      await expect(page.getByRole("button", { name: /^Join for/ })).toHaveText(["Join for $12 a term", "Join for $12 a term"]);
      await page.getByRole("button", { name: "Join for $12 a term" }).last().click();
      await expect(page.getByText("Confirming your payment. This takes a few seconds.")).toBeVisible();
      await picture(page, "confirming");
      await expect(page.getByRole("heading", { name: "You're in, Alex." })).toBeVisible();
      await expect(page).toHaveURL(`${BASE}${PAGE}`);
      await expect(countHeading(page)).toHaveText("8 career events");
      // The chip that says why it is eight is in sight, on a phone too.
      const ownField = page.getByRole("button", { name: "Tech", exact: true });
      await expect(ownField).toHaveAttribute("aria-pressed", "true");
      await expect(ownField).toBeInViewport({ ratio: 1 });
      await expect(page.locator("[data-slot=locked-cards]")).toHaveCount(0);
      await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
      await picture(page, "welcome");
      expect(tier.checkouts).toEqual([{ plan: "term", from: null }]);
      // They paid for it, so the menu has it from now on.
      await openMenu(page, size);
      await expect(tierLink(page)).toBeVisible();
      await picture(page, "member-menu");
    });

    test("a member browses events and positions, and finds a way back from an empty field", async ({ page, next }) => {
      await open(page, next, PAGE, { membership: paidPlan("month") });
      await expect(countHeading(page)).toContainText(`${CAREER_EVENTS.length} career events`);
      await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
      await expect(page.getByRole("link", { name: "Billing" })).toBeVisible();
      await picture(page, "member");

      // The next pages come by themselves, and the last ones say to ask first.
      await expect(async () => {
        await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollTo(0, scroller.scrollHeight));
        await expect(cards(page)).toHaveCount(CAREER_EVENTS.length, { timeout: 1000 });
      }).toPass();
      await expect(cards(page).getByRole("button", { name: "Ask the club if you're from another school" })).toHaveCount(6);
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

    test("the data page says what it is for, shows a real record and leads to a key", async ({ page, next }) => {
      const tier = await open(page, next, "/data?from=dev-forum");
      await expect(page.getByRole("heading", { level: 1 })).toHaveText("Campus events as data, for whatever you're building.");
      await expect(page).toHaveTitle("Wat2Do data");
      await expectNoIndex(page);
      await expect(page.getByText('"Winter Hackathon"')).toBeVisible();
      await expect(page.getByText(/hiring|your team/i)).toHaveCount(0);
      await wholePage(page, "data");
      await page.getByRole("button", { name: "Get a key for $99 a month" }).click();
      await expect(page.getByText("You're in. Make your first key and you can start.")).toBeVisible();
      await expect(page).toHaveURL(`${BASE}/data`);
      await picture(page, "data-joined");
      expect(tier.visits).toEqual(["dev-forum"]);
      expect(tier.checkouts).toEqual([{ plan: "company", from: "dev-forum" }]);
      await page.getByRole("link", { name: "Manage your keys" }).click();
      await expect(page.getByRole("group", { name: "Wat2Do data" }).getByRole("button", { name: "New key" })).toBeVisible();
    });

    test("the landing page has its section and its button, and no other page does", async ({ page, next }) => {
      await open(page, next, "/landing");
      const band = page.locator("section").filter({ has: page.getByRole("heading", { name: QUESTION }) });
      await expect(band.getByRole("link")).toHaveCount(7); // Six answers and the button.
      await openMenu(page, size);
      await expect(tierLink(page)).toBeVisible();
      await picture(page, "landing-bar");
      if (size === "mobile") await page.keyboard.press("Escape");
      await band.evaluate((section) => section.scrollIntoView({ block: "center" }));
      await picture(page, "landing-section");
      await band.getByRole("link", { name: "Lawyer" }).click();
      await expect(page).toHaveURL(`${BASE}${PAGE}?for=law`);
      await expect(answer(page, "Lawyer")).toBeChecked();

      // Someone who has not joined meets it nowhere else.
      for (const path of ["/events", "/clubs"]) {
        await page.goto(`${BASE}${path}`);
        await openMenu(page, size);
        await expect(page.getByRole("link", { name: "Clubs", exact: true }).first()).toBeVisible();
        await settle(page);
        await expect(page.getByText(NAME)).toHaveCount(0);
      }
      await page.goto(`${BASE}/profile?tab=settings`);
      await expect(page.getByRole("tab", { name: "Appearance" })).toBeVisible();
      await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
    });

    test("Billing shows the plan, and cancels and resumes it", async ({ page, next }) => {
      const tier = await open(page, next, "/profile?tab=billing", { membership: paidPlan("month") });
      const plan = page.getByRole("group", { name: NAME });
      await expect(plan.getByText(/^Renews on /)).toBeVisible();
      await expect(plan.getByText("CA$5.00")).toBeVisible();
      await expect(plan.getByText("Visa ending in 4242")).toBeVisible();
      await expect(page.getByRole("link", { name: "Receipt" })).toHaveCount(2);
      expect((await page.getByRole("link", { name: "Receipt" }).first().boundingBox())!.height).toBeGreaterThanOrEqual(44);
      await wholePage(page, "billing-active");

      await plan.getByRole("button", { name: "Cancel plan" }).click();
      const dialog = page.getByRole("dialog", { name: `Cancel ${NAME}?` });
      await expect(dialog.getByText(/^You keep it until /)).toBeVisible();
      await picture(page, "billing-cancel-question");
      await dialog.getByRole("button", { name: "Cancel plan" }).click();
      await expect(plan.getByText(/^Ends on .* You won't be charged again\.$/)).toBeVisible();
      await expect(plan.getByText(/^Renews on/)).toHaveCount(0);
      await wholePage(page, "billing-cancelled");

      await plan.getByRole("button", { name: "Resume plan" }).click();
      await expect(plan.getByText(/^Renews on/)).toBeVisible();
      expect(tier.asked).toEqual(expect.arrayContaining(["POST /premium/billing/cancel", "POST /premium/billing/resume"]));
    });

    test("Billing in every other state", async ({ page, next }) => {
      test.setTimeout(90_000);
      const gate = new Gate();
      const tier = await open(page, next, "/profile?tab=billing", { membership: paidPlan("month"), billingGate: gate });
      await expect(page.locator("[data-slot=item-group][aria-busy=true]")).toBeVisible();
      await picture(page, "billing-loading");
      gate.open();
      await expect(page.getByText(/^Renews on/)).toBeVisible();

      const look = async (name: string, set: Partial<CareerTier>, sees: string | RegExp) => {
        Object.assign(tier, { membership: paidPlan("month"), company: null, card: new CareerTier().card, invoices: null, keys: [] }, set);
        await page.reload();
        await expect(page.getByText(sees).first()).toBeVisible();
        await wholePage(page, `billing-${name}`);
      };
      await look("past-due", { membership: paidPlan("month", { status: "past_due", pay_by: inDays(3) }), invoices: [payment(0, "month", { status: "open" }), payment(-31, "month")] },
        /^Your last payment didn't go through\. Update your card by .* to keep it\.$/);
      // Stripe's page leads back to where they are, so only the page's own load tells they left.
      const back = page.waitForEvent("load");
      await page.getByRole("button", { name: "Update card" }).click();
      await back;
      expect(tier.asked).toContain("POST /premium/billing/portal");
      await expect(page).toHaveURL(BILLING);
      await look("paused", { membership: paidPlan("month", { status: "past_due" }) }, /so it's paused\. Update your card to turn it back on\.$/);
      await look("ended", { membership: paidPlan("month", { status: "canceled", renews_at: null, ends_at: inDays(-12) }) }, /^Ended on /);
      await expect(page.getByRole("link", { name: "Join again" })).toHaveAttribute("href", PAGE);
      await look("two-plans", { membership: paidPlan("term"), company: paidPlan("company"), keys: [{ id: "key-0", last4: "9f3c", created_at: inDays(-20), requests_this_month: 1204 }] }, "Ending in 9f3c");
      await look("no-card-no-payments", { card: null, invoices: [] }, "No payments yet");
      await expect(page.getByRole("button", { name: "Add card" })).toBeVisible();
      await look("refunded-and-open", { invoices: [
        payment(0, "month", { status: "open" }), payment(-31, "month", { refunded_cents: 200 }), payment(-62, "month", { status: "refunded", refunded_cents: 500 }), payment(-93, "month", { status: "void" }),
      ] }, /CA\$2\.00.* refunded$/);
      await expect(page.getByRole("link", { name: "Pay", exact: true })).toBeVisible();
      await expect(page.getByRole("link", { name: "Receipt" })).toHaveCount(2);
      await look("no-plan", { membership: null }, "No plan yet");
      await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
      await expect(page.getByRole("link", { name: `See ${NAME}` })).toBeVisible();

      tier.broken = ["GET /premium/billing"];
      tier.membership = paidPlan("month");
      await page.reload();
      await expect(page.getByText("Couldn't load your billing.")).toBeVisible({ timeout: 20_000 });
      await picture(page, "billing-failed");
      tier.broken = [];
      await page.getByRole("button", { name: "Try again" }).click();
      await expect(page.getByText(/^Renews on/)).toBeVisible();
    });

    test("a new key is shown once, among the data plan's rows", async ({ page, next }) => {
      await open(page, next, "/profile?tab=billing", {
        company: paidPlan("company"),
        keys: [{ id: "key-0", last4: "9f3c", created_at: inDays(-20), requests_this_month: 1204 }],
      });
      await expect(page.getByText("1,204 of 50,000 requests this month", { exact: false })).toBeVisible();
      await page.getByRole("button", { name: "New key" }).click();
      await expect(page.getByText("w2d_7pQx2mVd9sKr4TzaLw8Yc3Hn6BfEa81d")).toBeVisible();
      await wholePage(page, "billing-new-key");

      await page.reload();
      await expect(page.getByText("Ending in a81d")).toBeVisible();
      await expect(page.getByText(/^w2d_/)).toHaveCount(0);
      await page.getByRole("button", { name: "Delete the key ending in a81d" }).click();
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(page.getByText("Ending in a81d")).toHaveCount(0);
      await expect(page.getByText("Ending in 9f3c")).toBeVisible();
    });

    if (size === "mobile") {
      for (const [language, { premium }] of Object.entries({ de: german, ar: arabic })) {
        test(`Billing keeps its shape in ${language}`, async ({ page, next }) => {
          await page.addInitScript(([key, value]) => localStorage.setItem(key!, JSON.stringify(value)), [STORAGE_KEYS.LANGUAGE, language]);
          const tier = await open(page, next, "/profile?tab=billing", { membership: paidPlan("term"), company: paidPlan("company") });
          await expect(page.getByRole("button", { name: premium.billing.cancel })).toHaveCount(2);
          await expect(page.locator("html")).toHaveAttribute("dir", language === "ar" ? "rtl" : "ltr");
          await wholePage(page, `billing-${language}`);
          tier.company = null;
          tier.membership = paidPlan("month", { status: "past_due", pay_by: inDays(3) });
          tier.invoices = [payment(0, "month", { status: "open" }), payment(-31, "month", { refunded_cents: 200 })];
          await page.reload();
          await expect(page.getByRole("button", { name: premium.billing.updateCard })).toBeVisible();
          await wholePage(page, `billing-past-due-${language}`);
          await page.goto(`${BASE}${PAGE}`);
          await expect(cards(page).first()).toBeVisible();
          tier.membership = null;
          await page.reload();
          await expect(page.getByRole("heading", { level: 1 })).toHaveText(premium.question.title);
          await wholePage(page, `offer-${language}`);
        });
      }
    }
  });
}

test.describe("The career tier, whatever happens", () => {
  test.use({ viewport: { width: 1280, height: 800 } });
  const JOIN = "Join for $5 a month";

  test("a member who opens a link gets their list, on the link's field", async ({ page, next }) => {
    const tier = await open(page, next, `${PAGE}?from=lsat-discord&for=law`, { membership: paidPlan("month") });
    await expect(countHeading(page)).toHaveText("7 career events");
    await expect(page.getByRole("button", { name: /^Join/ })).toHaveCount(0);
    await expect(tierLink(page)).toBeVisible();
    expect(tier.visits).toEqual(["lsat-discord"]);
  });

  test("Join pressed twice pays once", async ({ page, next }) => {
    const tier = await open(page, next, PAGE, { leavesUnpaid: true });
    await page.getByRole("button", { name: JOIN }).first().dblclick();
    await expect(page.getByText("You weren't charged.")).toBeVisible();
    expect(tier.checkouts).toHaveLength(1);
  });

  test("back without paying says once that nothing was charged", async ({ page, next }) => {
    await open(page, next, `${PAGE}?unpaid=1`);
    await expect(page.getByText("You weren't charged.")).toBeVisible();
    await picture(page, "unpaid");
    await expect(page).toHaveURL(`${BASE}${PAGE}`);
    await page.reload();
    await expect(page.getByRole("button", { name: JOIN }).first()).toBeEnabled();
    await settle(page);
    await expect(page.getByText("You weren't charged.")).toHaveCount(0);
  });

  test("a slow payment is waited for, then says so", async ({ page, next }) => {
    test.setTimeout(75_000);
    const tier = await open(page, next, `${PAGE}?joined=1`);
    await expect(page.getByText("Confirming your payment. This takes a few seconds.")).toBeVisible();
    // Nothing starts another payment meanwhile.
    const waiting = page.getByRole("button", { name: "Please wait..." });
    await expect(waiting).toHaveCount(2);
    await expect(waiting.first()).toBeDisabled();
    await expect(page.getByRole("button", { name: JOIN })).toHaveCount(0);
    await expect(page.getByText("Your payment is taking longer than usual. Check again in a minute.")).toBeVisible({ timeout: 40_000 });
    await picture(page, "payment-late");
    tier.membership = paidPlan("month");
    await page.reload();
    await expect(page.getByRole("heading", { name: "You're in, Alex." })).toBeVisible();
  });

  test("an account without a school reads nothing about its school", async ({ page, next }) => {
    await open(page, next, `${PAGE}?for=tech`, { school: null });
    await expect(fieldCount(page)).toHaveText("7 tech events you can go to");
    await expect(page.getByText("6 online, 1 at other schools open to anyone", { exact: true })).toBeVisible();
  });

  test("a link with a field or a code of nobody's is the plain page", async ({ page, next }) => {
    const tier = await open(page, next, `${PAGE}?from=No%20Such%20Code!&for=astronaut`);
    await expect(fieldCount(page)).toContainText("career events you can go to");
    await expect(page.getByRole("radiogroup", { name: QUESTION }).getByRole("radio", { checked: true })).toHaveCount(0);
    expect(tier.visits).toEqual([]);
    // Medicine is a field, with too little coming up to be an answer today.
    await page.goto(`${BASE}${PAGE}?for=medicine`);
    await expect(fieldCount(page)).toContainText("career events you can go to");
    await expect(page.getByRole("radiogroup", { name: QUESTION }).getByRole("radio", { checked: true })).toHaveCount(0);
  });

  test("a page that cannot load says so and tries again", async ({ page, next }) => {
    const tier = await open(page, next, PAGE, { broken: ["GET /premium"] });
    await expect(page.getByText("Something went wrong")).toBeVisible({ timeout: 20_000 });
    await picture(page, "offer-failed");
    tier.broken = [];
    await page.getByRole("button", { name: "Try again" }).click();
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  });

  test("a sign-in that runs out is renewed without anybody noticing", async ({ page, next }) => {
    const tier = await open(page, next, PAGE);
    await expect(cards(page)).toHaveCount(3);
    tier.signInRanOut = true;
    await answer(page, "Lawyer").check({ force: true });
    await expect(fieldCount(page)).toHaveText("1 law event you can go to");
    expect(tier.signInRanOut).toBe(false);
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
  });

  test("a plan that ends while the page is open turns the list back into the offer", async ({ page, next }) => {
    const tier = await open(page, next, PAGE, { membership: paidPlan("month") });
    await expect(countHeading(page)).toContainText(`${CAREER_EVENTS.length} career events`);
    await withFilter(page, "Online", (chip) => {
      // Only now: any read after the plan ends turns the page, and its filters would be gone before the chip is found.
      tier.membership = paidPlan("month", { status: "canceled", renews_at: null, ends_at: inDays(0) });
      return chip.click();
    });
    await expect(page.getByRole("heading", { level: 1 })).toHaveText(QUESTION);
    await expect(page.getByRole("button", { name: JOIN }).first()).toBeVisible();
  });

  test("the first link is kept for a payment weeks later, once cookies are allowed", async ({ page, next }) => {
    const tier = await open(page, next, `${PAGE}?from=lsat-discord`);
    await expect(cards(page)).toHaveCount(3);
    const keptCode = async () => (await page.context().cookies(BASE)).find(({ name }) => name === STORAGE_KEYS.CAREER_LINK);
    expect(await keptCode()).toBeUndefined();
    await page.context().addCookies([{ name: STORAGE_KEYS.COOKIE_CHOICE, value: "accepted", url: BASE }]);
    await page.reload();
    await expect(cards(page)).toHaveCount(3);
    await expect.poll(async () => (await keptCode())?.value).toBe("lsat-discord");
    const days = ((await keptCode())!.expires * 1000 - Date.now()) / 86_400_000;
    expect(Math.round(days)).toBe(30);
    // Another link later on does not take its place.
    await page.goto(`${BASE}${PAGE}?from=other-forum`);
    await page.getByRole("button", { name: JOIN }).first().click();
    await expect.poll(() => tier.checkouts).toEqual([{ plan: "month", from: "lsat-discord" }]);
  });

  for (const { who, visitor, preview } of [
    { who: "a visitor", visitor: null, preview: false },
    { who: "another account", visitor: EXECUTIVE, preview: false },
    { who: "an account the server turns away", visitor: EXECUTIVE, preview: true },
  ]) {
    test(`${who} finds no trace of it while it is closed`, async ({ page, next }) => {
      const tier = Object.assign(new CareerTier(), { offered: false });
      if (preview) await asPreviewAccount(page, EXECUTIVE.email);
      await visit(page, next, visitor, tier);

      for (const path of [PAGE, `${PAGE}?from=lsat-discord&for=law`, "/data"]) {
        const response = await page.goto(`${BASE}${path}`);
        // CloudFront keeps this HTML for everybody.
        expect(await response!.text()).not.toMatch(TRACES);
        await expect(page.getByText("This page does not exist.")).toBeVisible();
        await expect(page).not.toHaveTitle(TRACES);
      }
      await picture(page, preview ? "not-found-preview" : "not-found");

      const landing = await page.goto(`${BASE}/landing`);
      expect(await landing!.text()).not.toMatch(TRACES);
      await settle(page);
      // The preview account's browser cannot know yet that the server turns it away.
      if (!preview) await expect(page.getByText(TRACES)).toHaveCount(0);
      if (visitor) {
        await page.goto(BILLING);
        await expect(page.getByRole("tab", { name: "Appearance" })).toBeVisible();
        await settle(page);
        await expect(page.getByRole("tab", { name: "Billing" })).toHaveCount(0);
      }

      // Nobody else's page even asks.
      if (!preview) expect(tier.asked).toEqual([]);
    });
  }
});
