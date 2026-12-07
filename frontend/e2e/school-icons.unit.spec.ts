import { existsSync, readdirSync } from "node:fs";
import { expect, test } from "@playwright/test";
import { getSchoolIconSrc } from "../src/shared/constants/schoolIcons";

const ICON_DIR = new URL("../public/images/schools/", import.meta.url);

test("every school icon file is listed, and every listed icon has its file", () => {
  const files = readdirSync(ICON_DIR).filter((name) => name.endsWith(".webp"));
  expect(files.length).toBeGreaterThan(0);
  for (const file of files) {
    const slug = file.replace(/\.webp$/, "");
    expect(getSchoolIconSrc(slug), slug).toBe(`/images/schools/${file}`);
  }
  for (const slug of ["uwaterloo", "utsg", "mcgill", "uqam"]) {
    const src = getSchoolIconSrc(slug);
    expect(src).not.toBeNull();
    expect(existsSync(new URL(`.${src}`, new URL("../public/", import.meta.url))), slug).toBe(true);
  }
});

test("a school without an icon gets none, so the picker shows its neutral tile", () => {
  expect(getSchoolIconSrc("testu")).toBeNull();
  expect(getSchoolIconSrc("")).toBeNull();
});
