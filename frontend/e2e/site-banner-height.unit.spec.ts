import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { SITE_BANNER_HEIGHT_PROPERTY, SITE_BANNER_SLOT, siteBannerHeight, siteBannerHeightInitScript }:
  typeof import("../src/app/siteBannerHeight") = require("../src/app/siteBannerHeight");

const stripOf = (height: number) => ({ getBoundingClientRect: () => ({ height }) }) as unknown as Element;

/** Runs the script on a page whose strip is `height` tall, or has none, and returns the height it reserves. */
function reservedFor(height: number | null): Record<string, string> {
  const reserved: Record<string, string> = {};
  const document = {
    querySelector: (selector: string) =>
      height !== null && selector === `[data-slot="${SITE_BANNER_SLOT}"]` ? stripOf(height) : null,
    documentElement: { style: { setProperty: (name: string, value: string) => { reserved[name] = value; } } },
  };
  new Function("document", siteBannerHeightInitScript)(document);
  return reserved;
}

test("the page reserves the strip's real height before its first paint, the same one the strip measures later", () => {
  // One line on a laptop, one on a phone, and a partner event wrapped over three.
  for (const height of [39.75, 36.5, 75.5]) {
    expect(reservedFor(height)).toEqual({ [SITE_BANNER_HEIGHT_PROPERTY]: siteBannerHeight(stripOf(height)) });
  }
  expect(siteBannerHeight(stripOf(39.75))).toBe("40px");
});

test("a page without the strip reserves nothing", () => {
  expect(reservedFor(null)).toEqual({});
});

test("the script runs right after the strip, and the navigation sits at the height it reserves", () => {
  const read = (path: string) => readFileSync(new URL(`../src/${path}`, import.meta.url), "utf8");
  expect(read("app/layout.tsx")).toMatch(/<SiteBanner school=\{school\} \/>\s*<script\s+id="site-banner-height-init"/);
  expect(read("index.css")).toContain(`top: var(${SITE_BANNER_HEIGHT_PROPERTY});`);
});
