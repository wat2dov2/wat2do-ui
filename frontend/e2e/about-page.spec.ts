import { test } from "next/experimental/testmode/playwright.js";
import { expect } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { VIEWPORTS, expectNothingCutOff, installMocks, openGates, settle } from "./campus-fixture";

/*
 * The About page in the built site, from its photos down to the two links it
 * ends with. The pictures it takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test(`the about page ends with how to help and where to go next (${name}, ${theme})`, async ({ page, next }) => {
      await page.setViewportSize(viewport);
      await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      await installMocks(page, next, openGates(), () => false);
      await page.goto(`${BASE}/about`);
      await settle(page);
      await expectNothingCutOff(page);
      await page.screenshot({ path: test.info().outputPath("about.png") });

      const card = (title: string) => page.locator("[data-slot=card]").filter({ hasText: title });
      const links = page.getByRole("link", { name: "Browse Events" });
      await links.evaluate(element => element.scrollIntoView({ block: "center" }));
      await settle(page);
      const [form, help, last] = await Promise.all([
        card("Get in touch").boundingBox(),
        card("How you can help us").boundingBox(),
        links.boundingBox(),
      ]);
      // One rhythm down to the end of the page.
      expect(last!.y - help!.y - help!.height).toBeCloseTo(help!.y - form!.y - form!.height, 0);
      await page.screenshot({ path: test.info().outputPath("about-end.png") });
    });
  }
}
