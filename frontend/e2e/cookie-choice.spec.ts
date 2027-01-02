import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EXECUTIVE, Gate, VIEWPORTS, cacheSignIn, installMocks, settle } from "./campus-fixture";

/*
 * The cookie choice in the built site: Google Analytics is never asked for
 * before a yes or after a no, and the data policy shows the answer and changes
 * it in place. Someone signed in is never asked, and can answer there. The
 * pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const BOX = "[data-slot=cookie-choice]";

// The box never asks an automated browser, so this one says it is a person's.
test.use({
  userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/142.0.0.0 Safari/537.36",
});

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

async function savedChoice(page: Page) {
  const cookies = await page.context().cookies(BASE);
  return cookies.find(cookie => cookie.name === STORAGE_KEYS.COOKIE_CHOICE)?.value;
}

async function googleCookies(page: Page) {
  const cookies = await page.context().cookies(BASE);
  return cookies.map(cookie => cookie.name).filter(cookie => cookie.startsWith("_ga"));
}

type Answer = "Reject" | "Accept";

/** The data policy's own two buttons. */
const policyAnswer = (page: Page, answer: Answer) =>
  page.getByRole("group", { name: "Cookie choice" }).getByRole("button", { name: answer });

/** The answer the data policy shows as chosen; none before someone has answered. */
const expectChosen = (page: Page, ...chosen: Answer[]) =>
  expect(page.getByRole("group", { name: "Cookie choice" }).locator("[aria-pressed=true]")).toHaveText(chosen);

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`cookie box (${name})`, () => {
    test.use({ viewport });

    test("analytics waits for a yes, stops at a no, and the answer is kept", async ({ page, next }) => {
      let analyticsRequests = 0;
      page.on("request", request => {
        if (/googletagmanager\.com|google-analytics\.com/.test(request.url())) analyticsRequests += 1;
      });
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
      await installMocks(page, next, openGates(), () => false);

      await page.goto(`${BASE}/events`);
      const box = page.locator(BOX);
      await expect(box).toBeVisible();
      await settle(page);
      await page.screenshot({ path: test.info().outputPath("box.png") });
      const reject = await box.getByRole("button", { name: "Reject" }).boundingBox();
      const accept = await box.getByRole("button", { name: "Accept" }).boundingBox();
      expect(accept!.width).toBeCloseTo(reject!.width, 0);

      await box.getByRole("link", { name: "Read our privacy policy" }).click();
      await expect(page).toHaveURL(`${BASE}/data-policy#cookies`);
      await expect(page.getByRole("heading", { name: "Cookies and browser storage" })).toBeInViewport();
      await settle(page);
      await page.screenshot({ path: test.info().outputPath("policy.png") });
      expect(await savedChoice(page)).toBeUndefined();
      expect(analyticsRequests).toBe(0);

      const loaded = page.waitForRequest(/googletagmanager\.com\/gtag/);
      await box.getByRole("button", { name: "Accept" }).click();
      await loaded;
      await expect(box).toHaveCount(0);
      await expectChosen(page, "Accept");
      expect(await savedChoice(page)).toBe("accepted");

      // Google's script is blocked here, so the cookies it would set are added by hand.
      await page.context().addCookies(["_ga", "_ga_TEST"].map(cookie => ({ name: cookie, value: "GS2.1.1", url: BASE })));
      await policyAnswer(page, "Reject").click();
      await expectChosen(page, "Reject");
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBe("rejected");
      await expect.poll(() => googleCookies(page)).toEqual([]);

      const requestsBefore = analyticsRequests;
      await page.goto(`${BASE}/events`, { waitUntil: "load" });
      await settle(page);
      // Longer than the idle moment analytics loads in after a yes.
      await page.waitForTimeout(2000);
      await expect(box).toHaveCount(0);
      expect(analyticsRequests).toBe(requestsBefore);
    });

    for (const theme of ["dark", "light"] as const) {
      test(`the data policy shows the answer and changes it in place (${theme})`, async ({ page, next }) => {
        await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
        await installMocks(page, next, openGates(), () => false);
        await page.goto(`${BASE}/data-policy`);
        const box = page.locator(BOX);
        await expect(box).toBeVisible();
        const answers = [policyAnswer(page, "Reject"), policyAnswer(page, "Accept")];
        await answers[0]!.evaluate(button => button.scrollIntoView({ block: "center" }));
        const places = () => Promise.all(answers.map(button => button.boundingBox()));
        const fills = () => Promise.all(answers.map(button => button.evaluate(element => getComputedStyle(element).backgroundColor)));

        await settle(page);
        await expectChosen(page);
        const [reject, accept] = await fills();
        expect(reject).toBe(accept);
        const before = await places();
        await page.screenshot({ path: test.info().outputPath("unanswered.png") });

        for (const [answer, saved] of [["Reject", "rejected"], ["Accept", "accepted"]] as const) {
          await policyAnswer(page, answer).click();
          await expectChosen(page, answer);
          // Answered, so the box has nothing left to ask.
          await expect(box).toHaveCount(0);
          expect(await savedChoice(page)).toBe(saved);
          await page.mouse.move(1, 1);
          await settle(page);
          // The chosen one stands out in either theme, and neither button moved.
          const [rejectFill, acceptFill] = await fills();
          expect(rejectFill).not.toBe(acceptFill);
          expect(await places()).toEqual(before);
          await page.screenshot({ path: test.info().outputPath(`${saved}.png`) });
        }

        // A no given in another tab counts here once this one is looked at again.
        await page.context().addCookies([{ name: STORAGE_KEYS.COOKIE_CHOICE, value: "rejected", url: BASE }]);
        await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange")));
        await expectChosen(page, "Reject");
      });
    }

    test("the sign-in page asks too, clear of its button", async ({ page, next }) => {
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
      await installMocks(page, next, openGates(), () => false);
      // As little of a phone's screen as its browser leaves with every bar out.
      if (name === "mobile") await page.setViewportSize({ width: viewport.width, height: 664 });
      await page.goto(`${BASE}/login`);
      const box = page.locator(BOX);
      await expect(box).toBeVisible();
      await settle(page);
      await page.screenshot({ path: test.info().outputPath("sign-in.png") });
      const proceed = await page.getByRole("button", { name: "Continue", exact: true }).boundingBox();
      expect(proceed!.y + proceed!.height).toBeLessThan((await box.boundingBox())!.y);

      await box.getByRole("button", { name: "Reject" }).click();
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBe("rejected");
    });

    test("someone signed in is never asked, and answers in the data policy", async ({ page, next }) => {
      let analyticsRequests = 0;
      page.on("request", request => {
        if (/googletagmanager\.com|google-analytics\.com/.test(request.url())) analyticsRequests += 1;
      });
      await page.addInitScript(() => Object.defineProperty(Navigator.prototype, "webdriver", { get: () => false }));
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE });
      await cacheSignIn(page, EXECUTIVE);
      const box = page.locator(BOX);
      await page.goto(`${BASE}/data-policy`, { waitUntil: "load" });
      await settle(page);
      // Longer than the idle moment analytics loads in after a yes.
      await page.waitForTimeout(2000);
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBeUndefined();
      expect(analyticsRequests).toBe(0);

      // By keyboard, which keeps its place on the button it pressed.
      await expectChosen(page);
      await policyAnswer(page, "Reject").focus();
      await page.keyboard.press("Enter");
      await expectChosen(page, "Reject");
      await expect(policyAnswer(page, "Reject")).toBeFocused();
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBe("rejected");
    });
  });
}
