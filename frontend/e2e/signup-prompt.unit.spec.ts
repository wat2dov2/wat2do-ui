import { expect, test } from "@playwright/test";
import {
  addBrowsingTime,
  isAutomatedBrowser,
  signupPromptShowsOn,
  signupPromptHighlights,
} from "../src/features/auth/lib/signupPrompt";
import type { Event } from "../src/shared/types";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-11-30T18:00:00Z");
const at = (offsetHours: number) => new Date(now + offsetHours * HOUR).toISOString();
const event = (id: number, title: string, startsInHours: number, image: string | null): Event =>
  ({
    id,
    school: "uwaterloo",
    title,
    source_image_url: image,
    occurrences: [{ dtstart_utc: at(startsInHours), dtend_utc: at(startsInHours + 2) }],
  }) as Event;

test("the prompt counts events on now or to come and fans posters of different events", () => {
  const poster = (name: string) => `https://media.wat2do.io/event-images/${name}.jpg`;
  const events = [
    event(1, "Bygone mixer", -30, poster("bygone")),
    event(2, "Games night", -1, poster("games")),
    event(3, "Games night", 24, poster("games-2")),
    event(4, "Bake sale", 26, null),
    event(5, "Karaoke", 48, poster("karaoke")),
    event(6, "Hackathon", 72, poster("hack")),
  ];

  const highlights = signupPromptHighlights(events, now, 3);

  expect(highlights.eventCount).toBe(5);
  expect(highlights.posters.map((p) => p.fallbackSrc)).toEqual([
    poster("games"),
    poster("karaoke"),
    poster("hack"),
  ]);
});

test("only visible seconds count, and a slept-through gap counts as one step", () => {
  expect(addBrowsingTime(10_000, 1_000, 2_000)).toBe(11_000);
  expect(addBrowsingTime(10_000, 6 * HOUR, 2_000)).toBe(12_000);
  expect(addBrowsingTime(10_000, -500, 2_000)).toBe(10_000);
});

test("crawlers and automated browsers never see the prompt", () => {
  const person = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
  expect(isAutomatedBrowser({ userAgent: person, webdriver: false })).toBe(false);
  expect(isAutomatedBrowser({ userAgent: person, webdriver: true })).toBe(true);
  expect(isAutomatedBrowser({ userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)", webdriver: false })).toBe(true);
  expect(isAutomatedBrowser({ userAgent: "Mozilla/5.0 HeadlessChrome/131.0", webdriver: false })).toBe(true);
});


test("only the events, clubs and positions pages are covered", () => {
  for (const page of ["/events", "/events/412", "/clubs", "/clubs/12/", "/positions"]) {
    expect(signupPromptShowsOn(page)).toBe(true);
  }
  for (const page of ["/", "/login", "/about", "/data-policy", "/events/submit", "/positions/submit", "/clubs/new", "/claim/abc", "/admin/events"]) {
    expect(signupPromptShowsOn(page)).toBe(false);
  }
});
