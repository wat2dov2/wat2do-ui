import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import readingMap from "../../backend/controlbox/reading_map.json" with { type: "json" };
import { summarizeReading } from "../src/features/admin/lib/readingMap";
import { SectionReading, isOnScreen } from "../src/features/reading-map/lib/sectionReading";

const LIMITS = { seenAfterSeconds: 1, maximumSeconds: 120 };
const start = (sections = ["top", "middle", "end"]) => new SectionReading(sections, LIMITS);

test("a section is on screen once half of it shows, or half the screen is full of it", () => {
  expect(isOnScreen(0, 300, 800)).toBe(false);
  expect(isOnScreen(149, 300, 800)).toBe(false);
  expect(isOnScreen(150, 300, 800)).toBe(true);
  expect(isOnScreen(390, 2000, 800)).toBe(false);
  expect(isOnScreen(400, 2000, 800)).toBe(true);
  // An empty section is never read.
  expect(isOnScreen(0, 0, 800)).toBe(false);
});

test("a visit says how far it got, what it saw and for how long", () => {
  const reading = start();
  reading.show("top", 0);
  reading.show("middle", 4000);
  reading.hide("top", 6400);
  // Passed in a blink: reached, not seen.
  reading.show("end", 9000);
  reading.hide("end", 9300);
  expect(reading.take(10_000)).toEqual([
    { section: "top", reached: true, seen: true, seconds: 6 },
    { section: "middle", reached: true, seen: true, seconds: 6 },
    { section: "end", reached: true, seen: false, seconds: 0 },
  ]);
});

test("a section jumped over is reached, and one below the last is not", () => {
  const reading = start();
  reading.show("middle", 0);
  expect(reading.take(2000)).toEqual([
    { section: "top", reached: true, seen: false, seconds: 0 },
    { section: "middle", reached: true, seen: true, seconds: 2 },
  ]);
});

test("time in the background is not reading, and coming back adds only what is new", () => {
  const reading = start();
  reading.show("top", 0);
  reading.pause(5000);
  expect(reading.take(5000)).toEqual([{ section: "top", reached: true, seen: true, seconds: 5 }]);
  // Closed from the background: nothing more to say.
  expect(reading.take(60_000)).toEqual([]);

  reading.resume(60_000);
  reading.hide("top", 63_000);
  reading.show("middle", 63_000);
  reading.pause(65_000);
  expect(reading.take(65_000)).toEqual([
    { section: "top", reached: false, seen: false, seconds: 3 },
    { section: "middle", reached: true, seen: true, seconds: 2 },
  ]);
});

test("a page left open adds no more than the longest stay", () => {
  const reading = start();
  reading.show("top", 0);
  expect(reading.take(3_600_000)).toEqual([{ section: "top", reached: true, seen: true, seconds: 120 }]);
  expect(reading.take(7_200_000)).toEqual([]);
});

test("a section the page does not list is left alone", () => {
  const reading = start();
  reading.show("elsewhere", 0);
  reading.hide("elsewhere", 5000);
  expect(reading.take(5000)).toEqual([]);
});

test("the map shows each section's share, average stay and where visits stopped", () => {
  const { visits, sections } = summarizeReading([
    { section: "top", reached: 10, seen: 8, seconds: 100 },
    { section: "middle", reached: 6, seen: 6, seconds: 30 },
    { section: "end", reached: 2, seen: 0, seconds: 0 },
  ]);
  expect(visits).toBe(10);
  expect(sections).toEqual([
    { section: "top", seen: 8, share: 0.8, averageSeconds: 13, stopped: 4 },
    { section: "middle", seen: 6, share: 0.6, averageSeconds: 5, stopped: 4 },
    { section: "end", seen: 0, share: 0, averageSeconds: 0, stopped: 2 },
  ]);
  expect(sections.reduce((total, section) => total + section.stopped, 0)).toBe(visits);
});

test("a section added after the others takes nobody away from the one above it", () => {
  const { visits, sections } = summarizeReading([
    { section: "top", reached: 10, seen: 10, seconds: 10 },
    { section: "new", reached: 1, seen: 1, seconds: 1 },
    { section: "end", reached: 7, seen: 7, seconds: 7 },
  ]);
  expect(visits).toBe(10);
  expect(sections.map(section => section.stopped)).toEqual([9, 0, 7]);
  expect(summarizeReading([])).toEqual({ visits: 0, sections: [] });
});

test("the About page marks the sections its map lists, in the same order", () => {
  const source = readFileSync(new URL("../src/features/contact/pages/AboutPage.tsx", import.meta.url), "utf8");
  const marked = [...source.matchAll(/data-reading-section="([a-z_]+)"/g)].map(match => match[1]);
  expect(marked).toEqual(readingMap.pages["/about"]);

  const page = readFileSync(new URL("../src/features/admin/pages/AdminReadingMapPage.tsx", import.meta.url), "utf8");
  for (const section of readingMap.pages["/about"]) expect(page).toContain(`  ${section}: "contact.`);
});
