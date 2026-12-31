import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EXECUTIVE, Gate, VIEWPORTS, cacheSignIn, installMocks, settle } from "./campus-fixture";

/*
 * The cookie box in the built site: Google Analytics is never asked for before
 * a yes or after a no, and the answer can be changed from the data policy.
 * Someone signed in is asked only when they open the box there. The pictures it
 * takes are kept with the run.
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
      expect(await savedChoice(page)).toBe("accepted");

      await page.getByRole("button", { name: "Change cookie choice" }).click();
      await box.getByRole("button", { name: "Reject" }).click();
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBe("rejected");

      const requestsBefore = analyticsRequests;
      await page.goto(`${BASE}/events`, { waitUntil: "load" });
      await settle(page);
      // Longer than the idle moment analytics loads in after a yes.
      await page.waitForTimeout(2000);
      await expect(box).toHaveCount(0);
      expect(analyticsRequests).toBe(requestsBefore);
    });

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

    test("someone signed in is asked only when they want to answer", async ({ page, next }) => {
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

      await page.getByRole("button", { name: "Change cookie choice" }).click();
      await box.getByRole("button", { name: "Reject" }).click();
      await expect(box).toHaveCount(0);
      expect(await savedChoice(page)).toBe("rejected");
    });
  });
}
