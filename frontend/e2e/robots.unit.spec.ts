import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const schoolsPath = "../src/shared/api/schools.server";
const schoolsApi = require(schoolsPath);
const schoolsModule = require.cache[require.resolve(schoolsPath)]!;
let requestSchool = "uwaterloo";
let brandRequest = false;
let directory: () => Promise<string[]> = async () => ["uwaterloo", "udem"];
schoolsModule.exports = {
  ...schoolsApi,
  getRequestSchool: async () => requestSchool,
  isBrandRequest: async () => brandRequest,
  isListedSchool: async (school: string) => (await directory()).includes(school),
};
const { default: robots } = require("../src/app/robots") as typeof import("../src/app/robots");
schoolsModule.exports = schoolsApi;

test.afterEach(() => {
  requestSchool = "uwaterloo";
  brandRequest = false;
  directory = async () => ["uwaterloo", "udem"];
});

test("a school's site lets crawlers render its pages and read its catalog, and keeps private tools out", async () => {
  requestSchool = "udem";
  expect(await robots()).toMatchObject({
    rules: [{
      userAgent: "*",
      // The longer Allow outranks Disallow: /api/, so a rendering crawler sees every event the browser does.
      allow: ["/", "/api/discovery"],
      // Login, onboarding and profile say noindex themselves, which a crawler can only read when it may fetch them.
      disallow: ["/admin/", "/api/", "/auth/", "/claim/", "/club-panel/", "/design-system", "/invite/"],
    }, { disallow: "/" }],
    sitemap: "https://udem.wat2do.io/sitemap.xml",
  });
});

test("Wat2Do's own address names the sitemap index of every school's site, though it serves the default school's lists", async () => {
  brandRequest = true;
  const rules = await robots();
  expect(rules.sitemap).toBe("https://wat2do.io/sitemap.xml");
  expect(rules.rules).toMatchObject([{ allow: ["/", "/api/discovery"] }, { disallow: "/" }]);
});

test("crawlers that train AI are kept out, search engines and assistants that link to a page are not", async () => {
  const { rules } = await robots();
  const training = (rules as { userAgent: string[]; disallow: string }[])[1]!;
  expect(training.disallow).toBe("/");
  for (const name of ["GPTBot", "ClaudeBot", "CCBot", "Google-Extended", "Bytespider", "meta-externalagent"]) expect(training.userAgent).toContain(name);
  for (const name of ["Googlebot", "Bingbot", "OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "Claude-User", "facebookexternalhit"]) expect(training.userAgent).not.toContain(name);
});

test("a host with no live school, made up or hidden, keeps every crawler out and names no sitemap", async () => {
  for (const school of ["zzqseotest", "testu"]) {
    requestSchool = school;
    expect(await robots()).toEqual({ rules: { userAgent: "*", disallow: "/" } });
  }
});

test("a school's site keeps its rules while the directory cannot be read, and says why", async () => {
  directory = async () => { throw new Error("API unavailable"); };
  const logged: unknown[][] = [];
  const log = console.error;
  console.error = (...args: unknown[]) => { logged.push(args); };
  try {
    const rules = await robots();
    expect(rules.sitemap).toBe("https://uwaterloo.wat2do.io/sitemap.xml");
    expect(rules.rules).toMatchObject([{ allow: ["/", "/api/discovery"] }, { disallow: "/" }]);
  } finally {
    console.error = log;
  }
  expect(logged).toEqual([["robots.txt could not read the school directory:", new Error("API unavailable")]]);
});
