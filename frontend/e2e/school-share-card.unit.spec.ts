import { expect, test } from "@playwright/test";
import socialPreviews from "../../backend/controlbox/social_previews.json" with { type: "json" };
import {
  buildSchoolShareCard,
  buildSchoolShareImage,
} from "../src/features/events/lib/schoolShareCard";
import type { School } from "../src/shared/api/schools.api";
import type { Event } from "../src/shared/types";

const now = Date.parse("2026-11-03T18:00:00Z");
const waterloo: School = {
  slug: "uwaterloo",
  name: "University of Waterloo",
  primary_color: "#6B238E",
  secondary_color: "#FFD54F",
  timezone: "America/Toronto",
  language: "en",
};
const laval: School = { ...waterloo, slug: "ulaval", name: "Université Laval", language: "fr" };

/** An event whose only session runs from `start` to `end` (ISO, UTC). */
const event = (id: number, start: string, end: string): Event => ({
  id, school: "uwaterloo", title: `Event ${id}`, occurrences: [{ dtstart_utc: start, dtend_utc: end }],
} as Event);
const ended = event(1, "2026-11-02T18:00:00Z", "2026-11-02T20:00:00Z");
const running = event(2, "2026-11-03T17:00:00Z", "2026-11-03T19:00:00Z");
const tomorrow = event(3, "2026-11-04T18:00:00Z", "2026-11-04T20:00:00Z");

test("the card counts only events that have not ended, in the school's colours and language", () => {
  expect(buildSchoolShareCard(waterloo, [ended, running, tomorrow], now)).toEqual({
    colors: { primary: "#6B238E", secondary: "#FFD54F" },
    schoolName: "University of Waterloo",
    eventsLine: "2 upcoming events",
    asOfLine: "As of Nov 3, 2026",
    siteLine: "uwaterloo.wat2do.io",
  });
  expect(buildSchoolShareCard(waterloo, [ended, tomorrow], now).eventsLine).toBe("1 upcoming event");
  expect(buildSchoolShareCard(waterloo, [ended], now).eventsLine).toBe("Campus events and clubs");
  expect(buildSchoolShareCard(laval, [running, tomorrow], now).eventsLine).toBe("2 événements à venir");
  expect(buildSchoolShareCard(laval, [tomorrow], now).eventsLine).toBe("1 événement à venir");
  expect(buildSchoolShareCard(laval, [], now).eventsLine).toBe("Événements et clubs du campus");
});

test("the count carries the school's own date, in its language", () => {
  // 2026-11-04 01:30 UTC is still the evening of November 3 in Waterloo and Québec.
  const evening = Date.parse("2026-11-04T01:30:00Z");
  expect(buildSchoolShareCard(waterloo, [tomorrow], evening).asOfLine).toBe("As of Nov 3, 2026");
  expect(buildSchoolShareCard(waterloo, [tomorrow], Date.parse("2026-11-04T05:30:00Z")).asOfLine).toBe("As of Nov 4, 2026");
  expect(buildSchoolShareCard(laval, [tomorrow], evening).asOfLine).toMatch(/^En date du 3\snov\.\s2026$/);
  expect(buildSchoolShareCard(laval, [tomorrow], Date.parse("2026-11-01T17:00:00Z")).asOfLine).toMatch(/^En date du 1er\snov\.\s2026$/);
  // Without a count there is nothing to date.
  expect(buildSchoolShareCard(waterloo, [ended], now).asOfLine).toBeNull();
});

test("the preview URL lives on the school's host and changes exactly when the card does", () => {
  const card = buildSchoolShareCard(waterloo, [running, tomorrow], now);
  const image = buildSchoolShareImage("uwaterloo", card);
  expect(image).toMatchObject({
    alt: "University of Waterloo · 2 upcoming events · As of Nov 3, 2026 · Wat2Do",
    width: socialPreviews.width,
    height: socialPreviews.height,
    type: "image/png",
  });
  expect(image.url).toMatch(/^https:\/\/uwaterloo\.wat2do\.io\/og-image\.png\?v=[\w-]{12}$/);
  // The alt text reads the card's own words, in the school's language.
  expect(buildSchoolShareImage("ulaval", buildSchoolShareCard(laval, [tomorrow], now)).alt)
    .toMatch(/^Université Laval · 1 événement à venir · En date du 3\snov\.\s2026 · Wat2Do$/);

  // Same drawing, same URL: an hour later both events are still upcoming.
  const later = buildSchoolShareCard(waterloo, [running, tomorrow], now + 60 * 60 * 1000 - 1);
  expect(buildSchoolShareImage("uwaterloo", later).url).toBe(image.url);
  // A finished event, a new day, a recoloured school or a renamed one is a new image.
  const afterRunningEnds = buildSchoolShareCard(waterloo, [running, tomorrow], Date.parse("2026-11-03T20:00:00Z"));
  for (const changed of [
    afterRunningEnds,
    buildSchoolShareCard(waterloo, [tomorrow, event(4, "2026-11-05T18:00:00Z", "2026-11-05T20:00:00Z")], Date.parse("2026-11-04T06:00:00Z")),
    buildSchoolShareCard({ ...waterloo, secondary_color: "#FFFFFF" }, [running, tomorrow], now),
    buildSchoolShareCard({ ...waterloo, name: "Waterloo" }, [running, tomorrow], now),
  ]) {
    expect(buildSchoolShareImage("uwaterloo", changed).url).not.toBe(image.url);
  }
});
