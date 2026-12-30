import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { Gate, VIEWPORTS, installMocks, settle } from "./campus-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * The school menu in the bar of the built site, with every live school in it.
 * Only the preview account sees it by country (`useQuickUi`). The pictures it
 * takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";

const menu = (page: Page) => page.getByRole("listbox", { name: "Search schools..." });
const country = (page: Page, name: string) => menu(page).getByRole("group", { name, exact: true });
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

async function openMenu(page: Page) {
  await page.goto(`${BASE}/events`);
  await settle(page);
  await page.getByRole("button", { name: "University of Waterloo", exact: true }).first().click();
  await expect(menu(page)).toBeVisible();
}

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`the school menu is in sections by country (${name}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize(viewport);
      await page.context().addCookies([
        { name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE },
        { name: STORAGE_KEYS.THEME, value: theme, url: BASE },
      ]);
      await installMocks(page, next, openGates(), () => false, { directory: SCHOOL_DIRECTORY });
      await openMenu(page);

      await expect(menu(page).getByRole("group")).toHaveCount(2);
      await expect(menu(page).getByRole("option")).toHaveCount(SCHOOL_DIRECTORY.length);
      const headings = await menu(page).getByRole("group").evaluateAll(groups =>
        groups.map(group => document.getElementById(group.getAttribute("aria-labelledby")!)!.textContent));
      expect(headings).toEqual(["Canada", "United States"]);
      await expect(country(page, "Canada").getByRole("option", { name: "York University", exact: true })).toHaveCount(1);
      await expect(country(page, "United States").getByRole("option", { name: "New York University", exact: true })).toHaveCount(1);
      // Each country's flag stands before its name, the names in line with the schools' under them.
      for (const name of ["Canada", "United States"]) {
        const flag = country(page, name).locator("p img");
        await expect(flag).toHaveCount(1);
        await expect.poll(() => flag.evaluate((image: HTMLImageElement) => image.complete && image.naturalWidth > 0)).toBe(true);
        const mark = (await country(page, name).locator("[data-slot=school-icon]").first().boundingBox())!;
        const box = (await flag.boundingBox())!;
        expect([Math.round(box.x), Math.round(box.width)]).toEqual([Math.round(mark.x), Math.round(mark.width)]);
      }
      await picture(page, "opened");

      // The heading stays over its schools while they scroll under it.
      await country(page, "United States").getByRole("option").nth(6).evaluate(option => option.scrollIntoView({ block: "center" }));
      const top = (await menu(page).boundingBox())!.y;
      expect(Math.abs((await country(page, "United States").getByText("United States", { exact: true }).boundingBox())!.y - top)).toBeLessThan(2);
      await picture(page, "scrolled");

      // A search keeps the heading of each country that still has a match.
      const search = page.getByRole("combobox", { name: "Search schools..." });
      await search.fill("cal");
      await expect(menu(page).getByRole("group")).toHaveCount(2);
      await search.fill("columbia");
      await expect(country(page, "Canada").getByRole("option")).toHaveText(["University of British Columbia"]);
      await expect(country(page, "United States").getByRole("option")).toHaveText(["Columbia University"]);
      await picture(page, "searched");
      await search.fill("berkeley");
      await expect(country(page, "Canada")).toHaveCount(0);
      // The arrow keys run through the schools alone, never onto a heading.
      await search.fill("columbia");
      await search.press("ArrowDown");
      await expect(menu(page).locator("[data-active=true]")).toHaveText("Columbia University");
    });
  }
}

test("everyone else's school menu stays one list", async ({ page, next }) => {
  await installMocks(page, next, openGates(), () => false, { directory: SCHOOL_DIRECTORY });
  await openMenu(page);
  await expect(menu(page).getByRole("option")).toHaveCount(SCHOOL_DIRECTORY.length);
  await expect(menu(page).getByRole("group")).toHaveCount(0);
});
