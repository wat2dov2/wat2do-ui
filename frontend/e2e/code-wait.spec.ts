import { test, type NextFixture } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { RESEND_WAIT_MS } from "../src/features/auth/lib/codeResend";
import { Gate, VIEWPORTS, installMocks } from "./campus-fixture";

/*
 * The code screen's countdown in the built site: a bar that drains at one steady
 * speed under the seconds. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";

test.use({ viewport: VIEWPORTS.mobile });

/** Opens the code screen with its new look on, as an emailed code has just gone out. */
async function openCodeScreen(page: Page, next: NextFixture) {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  await page.context().addCookies([{ name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE }]);
  await installMocks(page, next, gates, () => false);
  await page.route("**/api/auth/send-otp", route => route.fulfill({ json: { message: "sent" } }));
  await page.goto(`${BASE}/login`);
  await page.getByRole("textbox", { name: "Email address", exact: true }).fill("goose@uwaterloo.ca");
  await page.getByRole("button", { name: "Continue", exact: true }).click();
  await expect(page.getByText("We sent a 6-digit login code to goose@uwaterloo.ca. It should take under 15 seconds.")).toBeVisible();
}

const button = (page: Page) => page.getByRole("button", { name: "Resend code" });

/** How full the bar is, frame by frame, and when each frame was drawn. */
function watchBar(page: Page, ms: number) {
  return button(page).evaluate(async (element, length) => {
    const bar = element.parentElement!.lastElementChild!.querySelector("span > span")!;
    const frames: { at: number; share: number }[] = [];
    const start = performance.now();
    while (performance.now() - start < length) {
      const at = await new Promise<number>(resolve => requestAnimationFrame(resolve));
      frames.push({ at, share: new DOMMatrix(getComputedStyle(bar).transform).a });
    }
    return frames;
  }, ms);
}

test("the bar drains at one speed, with no steps", async ({ page, next }) => {
  await openCodeScreen(page, next);
  const frames = await watchBar(page, 2500);
  await page.screenshot({ path: test.info().outputPath("waiting.png") });

  const [first] = frames;
  expect(frames.length).toBeGreaterThan(20);
  for (const { at, share } of frames) {
    // Half a percent of the bar: a step each second would be over three.
    expect(Math.abs(share - (first!.share - (at - first!.at) / RESEND_WAIT_MS))).toBeLessThan(0.005);
  }
});

test("with reduced motion the bar only steps with the seconds", async ({ page, next }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await openCodeScreen(page, next);
  const shares = new Set((await watchBar(page, 2500)).map(({ share }) => Math.round(share * 1000)));
  expect(shares.size).toBeGreaterThan(1);
  expect(shares.size).toBeLessThanOrEqual(4);
});

test("the button stays where it was once the wait is over", async ({ page, next }) => {
  await page.clock.install();
  await openCodeScreen(page, next);
  await expect(button(page)).toContainText("New code in");
  const waiting = await button(page).boundingBox();
  await page.clock.fastForward(RESEND_WAIT_MS + 1000);
  await expect(button(page)).toHaveText("Resend code");
  const ready = await button(page).boundingBox();
  expect(ready!.y).toBe(waiting!.y);
  await page.screenshot({ path: test.info().outputPath("ready.png") });
});
