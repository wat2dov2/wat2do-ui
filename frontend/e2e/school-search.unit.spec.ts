import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import type { SchoolSummary } from "../src/shared/api/schools.api";
import { closestSchools, searchSchools } from "../src/shared/lib/schoolSearch";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

const require = createRequire(import.meta.url);
const { getSchoolDirectoryForPage } = require("../src/shared/api/schools.server") as typeof import("../src/shared/api/schools.server");

const originalFetch = globalThis.fetch;
let schools: SchoolSummary[] = [];

// The names people type are added on the way to the page, so the search is tested on what the page is handed.
test.beforeAll(async () => {
  globalThis.fetch = async () => Response.json(SCHOOL_DIRECTORY);
  schools = await getSchoolDirectoryForPage("uwaterloo");
  globalThis.fetch = originalFetch;
});

const found = (typed: string) => searchSchools(schools, typed).map((school) => school.slug);
const closest = (typed: string) => closestSchools(schools, typed).map((school) => school.slug);

test("a page gets each school's other names and nothing else from the follow settings", () => {
  const names = (slug: string) => schools.find((school) => school.slug === slug)?.other_names;
  expect(names("tmu")).toContain("ryerson");
  // Its sister campuses' addresses stay theirs.
  expect(names("utm")).toEqual(["uoft"]);
  expect(names("ubc")).toBeUndefined();
  for (const school of schools) {
    expect(Object.keys(school).filter((key) => !(key in SCHOOL_DIRECTORY[0]!) && key !== "other_names")).toEqual([]);
  }
});

test("a school is found by its short names, its old name and its city", () => {
  expect(found("")).toEqual(schools.map((school) => school.slug));
  expect(found("uoft")).toEqual(["utm", "utsc", "utsg"]);
  expect(found("U of T").slice(0, 3)).toEqual(["utm", "utsc", "utsg"]);
  expect(found("ryerson")).toEqual(["tmu"]);
  expect(found("tmu")[0]).toBe("tmu");
  expect(found("uw")[0]).toBe("uwaterloo");
  // Laurier is in Waterloo too, after the school of that name.
  expect(found("waterloo")).toEqual(["uwaterloo", "wlu"]);
  expect(found("ut")).toEqual(expect.arrayContaining(["utm", "utsc", "utsg", "uta", "utsa"]));
  expect(found("queens")).toEqual(["queensu"]);
  expect(found("montreal")).toEqual(expect.arrayContaining(["udem", "uqam", "mcgill", "concordia"]));
  expect(found("cal state fullerton")).toEqual(["csuf"]);
  expect(found("uwaterloo.ca")).toEqual(["uwaterloo"]);
  expect(found("zzzz")).toEqual([]);
  expect(found("?")).toEqual([]);
});

test("a mistyped address finds the school it meant, and nonsense finds none", () => {
  expect(closest("waterloo")).toEqual(["uwaterloo"]);
  expect(closest("waterlo")).toEqual(["uwaterloo"]);
  expect(closest("uwaterlooo")).toEqual(["uwaterloo"]);
  expect(closest("mcgil")).toEqual(["mcgill"]);
  expect(closest("mcigll")).toEqual(["mcgill"]);
  expect(closest("uottawa")).toEqual(["ottawa"]);
  expect(closest("ryerson")).toEqual(["tmu"]);
  expect(closest("ubco")).toEqual(["ubc"]);
  expect(closest("utoronto")).toEqual(["utsc", "utsg"]);
  // One name, several campuses.
  expect(closest("uoft")).toEqual(["utm", "utsc", "utsg"]);
  for (const nonsense of ["sdfdsf", "asdf", "testu", "x", "blog", "api"]) expect(closest(nonsense)).toEqual([]);
});
