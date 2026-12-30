import { expect, test } from "@playwright/test";
import { existsSync } from "node:fs";
import { createRequire } from "node:module";
import { resolve } from "node:path";
import type { SchoolSummary } from "../src/shared/api/schools.api";
import { countryFlagSrc, groupSchoolsByRegion, nearbySchools, schoolCountry, sortSchoolsByCountry } from "../src/shared/campus/campusLocations";
import { isBrandHostname } from "../src/shared/constants/schools";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";
import { renderSitemapIndex, renderUrlset } from "../src/shared/lib/sitemaps";

const summary = (slug: string, name: string): SchoolSummary => ({
  slug, name, city: null, language: "en", primary_color: "#000000", secondary_color: "#FED34C", timezone: "America/Toronto",
} as SchoolSummary);
const schools = [
  summary("uwaterloo", "University of Waterloo"),
  summary("wlu", "Wilfrid Laurier University"),
  summary("guelph", "University of Guelph"),
  summary("udem", "Université de Montréal"),
  summary("ubc", "University of British Columbia"),
  summary("berkeley", "University of California, Berkeley"),
  summary("cornell", "Cornell University"),
  summary("columbia", "Columbia University"),
];

const require = createRequire(import.meta.url);
const schoolsPath = "../src/shared/api/schools.server";
const schoolsApi = require(schoolsPath);
const schoolsModule = require.cache[require.resolve(schoolsPath)]!;
let brandRequest = true;
let requestSchool = "uwaterloo";
let directory: () => Promise<SchoolSummary[]> = async () => schools;
schoolsModule.exports = {
  ...schoolsApi,
  getRequestSchool: async () => requestSchool,
  getSchoolDirectory: () => directory(),
  isBrandRequest: async () => brandRequest,
  isListedSchool: async (school: string) => (await directory()).some((item) => item.slug === school),
};
const sitemap = require("../src/app/sitemap.xml/route") as typeof import("../src/app/sitemap.xml/route");
const brandSitemap = require("../src/app/brand-sitemap.xml/route") as typeof import("../src/app/brand-sitemap.xml/route");
schoolsModule.exports = schoolsApi;

test.afterEach(() => {
  brandRequest = true;
  requestSchool = "uwaterloo";
  directory = async () => schools;
});

test("the hub groups campuses by province or state, Canada's first, each group alphabetical", () => {
  // testu has no campus address, as a hidden school has none.
  const regions = groupSchoolsByRegion([...schools, summary("testu", "Test University")]);
  expect(regions.map((region) => [region.name, region.schools.map((school) => school.slug)])).toEqual([
    ["British Columbia", ["ubc"]],
    ["Ontario", ["guelph", "uwaterloo", "wlu"]],
    ["Quebec", ["udem"]],
    ["California", ["berkeley"]],
    ["New York", ["columbia", "cornell"]],
  ]);
});

test("the school menu lists the country you are in first, each country's schools in the order given", () => {
  const order = (nearSchool: string) =>
    sortSchoolsByCountry([schools[5]!, summary("testu", "Test University"), ...schools.slice(0, 5), ...schools.slice(6)], nearSchool)
      .map((school) => school.slug);
  const canadian = ["uwaterloo", "wlu", "guelph", "udem", "ubc"];
  const american = ["berkeley", "cornell", "columbia"];
  expect(order("guelph")).toEqual([...canadian, ...american, "testu"]);
  expect(order("columbia")).toEqual([...american, ...canadian, "testu"]);
  expect(order("testu")).toEqual([...canadian, ...american, "testu"]);
});

test("every school's country has its flag", () => {
  const countries = new Set(SCHOOL_DIRECTORY.map((school) => schoolCountry(school.slug)!));
  expect([...countries].sort()).toEqual(["CA", "US"]);
  for (const country of countries) {
    expect(existsSync(resolve(process.cwd(), `public${countryFlagSrc(country)}`)), country).toBe(true);
  }
});

test("the footer's nearby campuses are the closest others, nearest first", () => {
  expect(nearbySchools("uwaterloo", schools, 2).map((school) => school.slug)).toEqual(["wlu", "guelph"]);
  expect(nearbySchools("columbia", schools, 3).map((school) => school.slug)).toEqual(["cornell", "udem", "guelph"]);
  // A school with no campus on the map links only the hub.
  expect(nearbySchools("testu", schools, 4)).toEqual([]);
});

test("only Wat2Do's own address counts as the brand host, not a school's site or a bare dev host", () => {
  for (const hostname of ["wat2do.io", "www.wat2do.io", "wat2do.localhost"]) expect(isBrandHostname(hostname), hostname).toBe(true);
  for (const hostname of ["uwaterloo.wat2do.io", "udem.wat2do.localhost", "localhost", "example.com"]) {
    expect(isBrandHostname(hostname), hostname).toBe(false);
  }
});

test("sitemaps follow the protocol and escape what XML needs escaped", () => {
  expect(renderUrlset([
    { url: "https://uwaterloo.wat2do.io/events?a=1&b=2", lastModified: new Date("2026-12-09T15:00:00Z"), changeFrequency: "daily", priority: 1 },
    { url: "https://uwaterloo.wat2do.io/clubs" },
  ])).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<url>
<loc>https://uwaterloo.wat2do.io/events?a=1&amp;b=2</loc>
<lastmod>2026-12-09T15:00:00.000Z</lastmod>
<changefreq>daily</changefreq>
<priority>1</priority>
</url>
<url>
<loc>https://uwaterloo.wat2do.io/clubs</loc>
</url>
</urlset>
`);
  expect(renderSitemapIndex(["https://wat2do.io/brand-sitemap.xml"])).toBe(`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
<sitemap>
<loc>https://wat2do.io/brand-sitemap.xml</loc>
</sitemap>
</sitemapindex>
`);
});

test("wat2do.io's sitemap is the index of its own pages' sitemap and every live school's", async () => {
  const response = await sitemap.GET();
  expect(response.status).toBe(200);
  expect(response.headers.get("content-type")).toBe("application/xml; charset=utf-8");
  const body = await response.text();
  expect(body).toContain("<sitemapindex");
  expect([...body.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([
    "https://wat2do.io/brand-sitemap.xml",
    ...schools.map((school) => `https://${school.slug}.wat2do.io/sitemap.xml`),
  ]);
});

test("the index answers 503 while the directory cannot be read, so a crawler never keeps an empty one", async () => {
  directory = async () => { throw new Error("API unavailable"); };
  const log = console.error;
  console.error = () => {};
  try {
    const response = await sitemap.GET();
    expect(response.status).toBe(503);
    expect(response.headers.get("retry-after")).toBe("3600");
  } finally {
    console.error = log;
  }
});

test("a host with no live school, made up or hidden, has no sitemap; a school's site keeps its own while the directory cannot be read", async () => {
  brandRequest = false;
  for (const school of ["zzqseotest", "testu"]) {
    requestSchool = school;
    expect((await sitemap.GET()).status, school).toBe(404);
  }
  requestSchool = "uwaterloo";
  directory = async () => { throw new Error("API unavailable"); };
  const logged: unknown[] = [];
  const log = console.error;
  console.error = (message: unknown) => { logged.push(message); };
  try {
    const response = await sitemap.GET();
    expect(response.status).toBe(200);
    expect(await response.text()).toContain("<loc>https://uwaterloo.wat2do.io/events</loc>");
  } finally {
    console.error = log;
  }
  expect(logged[0]).toBe("Sitemap could not read the school directory:");
});

test("Wat2Do's own pages have a sitemap on wat2do.io only", async () => {
  const response = await brandSitemap.GET();
  expect(response.status).toBe(200);
  expect([...(await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => match[1])).toEqual([
    "https://wat2do.io/schools",
    "https://wat2do.io/about",
    "https://wat2do.io/promote",
    "https://wat2do.io/support-local",
    "https://wat2do.io/data-policy",
    "https://wat2do.io/club-payout-terms",
  ]);
  brandRequest = false;
  expect((await brandSitemap.GET()).status).toBe(404);
});
