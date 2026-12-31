import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { OTHER_CLUBS_EXECUTIVE, VIEWPORTS, asPreviewAccount, cacheSignIn, expectNothingCutOff, installMocks, openGates, settle } from "./campus-fixture";

/*
 * Onboarding's steps by name in the built site, which only the preview account
 * sees (`useQuickUi`). Everybody else keeps the dots. The pictures it takes are
 * kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const NAMES = ["Year", "Interests", "Events", "Faculty", "Emails"];

const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
const progress = (page: Page) => page.getByRole("progressbar", { name: /step \d of \d/i });
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });

async function open(page: Page, next: NextFixture, preview: boolean) {
  const saved: unknown[] = [];
  await cacheSignIn(page, OTHER_CLUBS_EXECUTIVE);
  if (preview) {
    await asPreviewAccount(page, OTHER_CLUBS_EXECUTIVE.email);
    await page.context().addCookies([{ name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE }]);
  }
  await installMocks(page, next, openGates(), () => false, { visitor: OTHER_CLUBS_EXECUTIVE });
  await page.route("**/api/notification-preferences*", route => route.fulfill({ json: { preferences: [] } }));
  await page.route("**/api/users/me/profile*", async (route) => {
    saved.push(route.request().postDataJSON());
    await route.fulfill({ json: { status: "success" } });
  });
  await page.goto(`${BASE}/onboarding?school=uwaterloo`);
  await settle(page);
  return saved;
}

/** The bar stands at this step, and says so to a screen reader too. */
async function expectStep(page: Page, step: number) {
  await expect(progress(page)).toHaveAttribute("aria-valuenow", String(step));
  await expect(progress(page)).toHaveAttribute("aria-valuemax", String(NAMES.length));
  await expect(progress(page)).toHaveAttribute("aria-valuetext", NAMES[step - 1]!);
  await expect(progress(page).getByText(NAMES[step - 1]!, { exact: true }).filter({ visible: true })).toHaveCount(1);
  await expectNothingCutOff(page);
}

for (const [size, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`the steps are named and the button follows the answer (${size}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize(viewport);
      await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      const saved = await open(page, next, true);

      // It begins with the first question, which has to be answered.
      await expectStep(page, 1);
      await expect(button(page, "Back")).toHaveCount(0);
      await expect(button(page, "Continue")).toBeDisabled();
      await picture(page, "1-year");
      await page.getByRole("button", { name: /First Year/i }).click();
      await expect(button(page, "Continue")).toBeEnabled();
      await picture(page, "1-year-answered");
      await button(page, "Continue").click();

      // A question that can be left out says so until something is picked.
      await expectStep(page, 2);
      await expect(button(page, "Continue")).toHaveCount(0);
      await expect(button(page, "Skip")).toBeEnabled();
      await page.getByRole("button", { name: "Health", exact: true }).click();
      await expect(button(page, "Skip")).toHaveCount(0);
      await settle(page);
      await picture(page, "2-interests");
      await button(page, "Continue").click();

      await expectStep(page, 3);
      await expect(page.getByText(/5 other students/)).toHaveCount(0);
      await settle(page);
      await picture(page, "3-events");
      await button(page, "Skip").click();

      await expectStep(page, 4);
      await settle(page);
      await picture(page, "4-faculty");

      // Back keeps the answers.
      await button(page, "Back").click();
      await expectStep(page, 3);
      await button(page, "Back").click();
      await expectStep(page, 2);
      await expect(button(page, "Continue")).toBeEnabled();
      await button(page, "Continue").click();
      await button(page, "Skip").click();
      await expectStep(page, 4);
      await button(page, "Skip").click();

      await expectStep(page, 5);
      await expect(page.getByText("Morning email", { exact: true })).toBeVisible();
      await settle(page);
      await picture(page, "5-emails");
      await expect.poll(() => saved).toEqual([{ faculty: null, school: "uwaterloo", interests: ["Health"], is_first_year: true }]);
    });
  }
}

test("everybody else keeps the greeting and the dots", async ({ page, next }) => {
  await open(page, next, false);
  await expect(progress(page)).toHaveAttribute("aria-valuemax", "5");
  await expect(progress(page)).toHaveAttribute("aria-valuenow", "1");
  await expect(progress(page)).not.toHaveAttribute("aria-valuetext", /./);
  await expect(page.getByText("Year", { exact: true })).toHaveCount(0);
  await expect(button(page, "Continue")).toBeEnabled();
});
