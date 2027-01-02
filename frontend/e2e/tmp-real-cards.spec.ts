import { test } from "next/experimental/testmode/playwright.js";
import { expect } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { installMocks, openGates, settle } from "./campus-fixture";

// TEMPORARY: the cards with today's real data, and the live page before them. Removed before the merge.
const UA = { headers: { "user-agent": "Mozilla/5.0 (compatible; preview-check)" } };
const read = async (url: string) => {
  const answer = await fetch(url, UA);
  if (!answer.ok) throw new Error(`${url} ${answer.status}`);
  return answer.json();
};
const SIZES = { phone: { width: 390, height: 844 }, laptop: { width: 1440, height: 900 } } as const;
const LOOKS: [string, keyof typeof SIZES, "dark" | "light", string][] = [
  ...["uwaterloo", "utsg", "nyu", "houston", "georgiastate", "unlv", "ulaval", "umich"].flatMap(school =>
    [[school, "phone", "dark", "en"], [school, "laptop", "dark", "en"]] as [string, keyof typeof SIZES, "dark", string][]),
  ["uwaterloo", "phone", "light", "en"], ["uwaterloo", "laptop", "light", "en"], ["utsg", "laptop", "light", "en"],
  ["uwaterloo", "phone", "dark", "ar"], ["uwaterloo", "laptop", "dark", "ar"], ["ulaval", "phone", "dark", "fr"], ["uwaterloo", "laptop", "dark", "de"], ["uwaterloo", "phone", "dark", "ta"],
];

for (const [school, size, theme, language] of LOOKS) {
  test(`real ${school} ${size} ${theme} ${language}`, async ({ page, next }) => {
    test.setTimeout(90_000);
    const [events, clubs, positions] = await Promise.all(["events", "clubs", "positions"].map(async resource =>
      (await read(`https://wat2do.io/api/discovery?school=${school}&resource=${resource}`)).items));
    const directory = await read("https://wat2do.io/api/schools?q=&limit=500");
    const record = directory.find((one: { slug: string }) => one.slug === school);
    const base = `http://${school}.wat2do.localhost:3000`;
    await page.setViewportSize(SIZES[size]);
    await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: base }]);
    await page.addInitScript(([key, value]) => localStorage.setItem(key, value), [STORAGE_KEYS.LANGUAGE, language] as const);
    await installMocks(page, next, openGates(), () => false, { campus: { ...record, events }, clubs, positions, directory });
    await page.goto(`${base}/about`);
    const features = page.locator('[data-slot=section]:has([data-slot=form-grid])');
    await features.evaluate(element => element.scrollIntoView({ block: "start" }));
    await settle(page);
    for (const card of await features.locator("[data-slot=card]").all()) { await card.scrollIntoViewIfNeeded(); await settle(page); }
    await page.waitForTimeout(1500);
    const sizes = await features.locator("[data-slot=card]").evaluateAll(cards => cards.map(card => `${Math.round(card.getBoundingClientRect().width)}x${Math.round(card.getBoundingClientRect().height)}`));
    const broken = await features.locator("[data-slot=lazy-image]").evaluateAll(all => all.filter(one => one.getAttribute("data-image-state") !== "loaded").length);
    console.log(school, size, theme, language, sizes.join(" "), "not loaded", broken, await features.locator("svg text").allTextContents());
    await features.screenshot({ path: test.info().outputPath(`real-${school}-${size}-${theme}-${language}.png`) });
    if (school === "uwaterloo" && language === "en") await page.screenshot({ path: test.info().outputPath(`screen-${size}-${theme}.png`) });
  });
}

for (const size of ["phone", "laptop"] as const) {
  test(`before ${size}`, async ({ browser }) => {
    test.setTimeout(90_000);
    const context = await browser.newContext({ viewport: SIZES[size], deviceScaleFactor: 2 });
    await context.addCookies([{ name: STORAGE_KEYS.THEME, value: "dark", url: "https://wat2do.io" }]);
    const page = await context.newPage();
    await page.goto("https://wat2do.io/about");
    const features = page.locator('[data-slot=section]:has([data-slot=form-grid])');
    await expect(features).toBeVisible();
    await features.evaluate(element => element.scrollIntoView({ block: "start" }));
    await page.waitForTimeout(3000);
    await features.screenshot({ path: test.info().outputPath(`before-${size}.png`) });
    await context.close();
  });
}
