import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
const require = createRequire(import.meta.url);
const originals = new Map<string, unknown>();
for (const [path, symbol] of [
  ["../src/shared/api/schools.server", "isListedSchool"],
  ["../src/features/events/api/eventFeed.server", "getSchoolBrowseSnapshot"],
  ["../src/features/positions/api/positionDirectory.server", "getPositionDirectorySnapshot"],
  ["../src/features/clubs/api/clubDirectory.server", "getClubDirectorySnapshot"],
]) {
  require(path);
  const module = require.cache[require.resolve(path)]!;
  originals.set(path, module.exports);
  module.exports = { ...module.exports, [symbol]: async (school: string) => symbol === "isListedSchool"
    ? ["uwaterloo", "uwo"].includes(school)
    : { items: [{ school }], generated_at: 123 } };
}
const { GET } = require("../src/app/api/discovery/route") as typeof import("../src/app/api/discovery/route");
for (const [path, exports] of originals) require.cache[require.resolve(path)]!.exports = exports;
const { NextRequest } = require("next/server");
const discoveryCache = require("../../backend/controlbox/discovery_cache.json") as { cdn_ttl_seconds: number; cdn_stale_while_revalidate_seconds: number };
const nextConfig = (require("../next.config") as { default: import("next").NextConfig }).default;

/** What CloudFront reads on every public page and snapshot: fresh for the TTL, then answered stale while it refreshes. */
const PUBLIC_CDN_CACHE = `public, max-age=0, s-maxage=${discoveryCache.cdn_ttl_seconds}, stale-while-revalidate=${discoveryCache.cdn_stale_while_revalidate_seconds}`;

test("public snapshots are CDN-cacheable and remain explicitly school-scoped", async () => {
  for (const school of ["uwaterloo", "uwo"]) {
    const response = await GET(new NextRequest(`http://localhost/api/discovery?school=${school}&resource=clubs`));
    expect(response.headers.get("cache-control")).toBe(PUBLIC_CDN_CACHE);
    expect(response.headers.get("set-cookie")).toBeNull();
    // Rendering crawlers may read it, but the JSON itself is never a search result.
    expect(response.headers.get("x-robots-tag")).toBe("noindex");
    expect(await response.json()).toEqual({ items: [{ school }], generated_at: 123 });
  }
});

test("invalid discovery requests are not published as cacheable catalogs", async () => {
  const response = await GET(new NextRequest("http://localhost/api/discovery?school=unknown&resource=clubs"));
  expect(response.status).toBe(400);
  expect(response.headers.get("cache-control")).not.toContain("public");
  expect(response.headers.get("x-robots-tag")).toBe("noindex");
});

test("public browse pages are answered from CloudFront's copy while it renders the next", async () => {
  const rules = await nextConfig.headers!();
  const cached = rules.filter((rule) => rule.headers.some((header) => header.key === "Cache-Control" && header.value === PUBLIC_CDN_CACHE));
  expect(cached.map((rule) => rule.source)).toEqual(expect.arrayContaining(["/events", "/events/:id(\\d+)", "/clubs", "/clubs/:id(\\d+)", "/positions"]));
  // Only the public browse pages: no rule reaches the API, the root redirect or a signed-in page.
  for (const rule of rules) expect(rule.source).not.toMatch(/^\/(api|profile|admin|club-panel|login)?(\/|$)/);
});
