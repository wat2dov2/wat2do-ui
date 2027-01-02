import { readFileSync } from "node:fs";
import { expect, test } from "@playwright/test";
import {
  addScrolledDown,
  isAutomatedBrowser,
  scrolledFarEnough,
  signupPromptOpens,
  signupPromptWaitMs,
  signupPromptWatchesScrollOn,
} from "../src/features/auth/lib/signupPrompt";
import { onlyInstagramReader } from "../src/features/auth/lib/signupPromptClaim";
import { signupPromptHighlights } from "../src/features/auth/lib/signupPromptHighlights";
import {
  markSignupPromptDismissed,
  signupPromptDismissed,
  useSignupPromptStore,
} from "../src/features/auth/store/signupPrompt.store";
import { SUPPORTED_LANGUAGES } from "../src/shared/constants/languages";
import type { Event } from "../src/shared/types";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

const HOUR = 60 * 60 * 1000;
const now = Date.parse("2026-11-30T18:00:00Z");
const at = (offsetHours: number) => new Date(now + offsetHours * HOUR).toISOString();
const event = (
  id: number,
  title: string,
  startsInHours: number,
  image: string | null,
  club = `Club of ${title}`,
): Event =>
  ({
    id,
    school: "uwaterloo",
    title,
    club,
    source_image_url: image,
    occurrences: [{ dtstart_utc: at(startsInHours), dtend_utc: at(startsInHours + 2) }],
  }) as Event;

/** A document whose cookie jar keeps the last value written per name, as a browser's does. */
function fakeBrowser(hostname: string) {
  const jar = new Map<string, string>();
  const written: string[] = [];
  Object.assign(globalThis, {
    window: { location: { hostname }, localStorage: { getItem: () => null, setItem() {}, removeItem() {} } },
    document: {
      get cookie() {
        return [...jar].map(([name, value]) => `${name}=${value}`).join("; ");
      },
      set cookie(line: string) {
        written.push(line);
        const [pair] = line.split(";");
        const [name, value] = pair.split("=");
        jar.set(name, value);
      },
    },
  });
  return written;
}

test.afterEach(() => {
  Reflect.deleteProperty(globalThis, "window");
  Reflect.deleteProperty(globalThis, "document");
  useSignupPromptStore.setState({ prompt: null });
});

test("actions that need an account always open the popup, calendar and scrolling only until it is dismissed", () => {
  for (const dismissed of [false, true]) {
    expect(signupPromptOpens("account", dismissed)).toBe(true);
  }
  expect(signupPromptOpens("calendar", false)).toBe(true);
  expect(signupPromptOpens("scroll", false)).toBe(true);
  expect(signupPromptOpens("calendar", true)).toBe(false);
  expect(signupPromptOpens("scroll", true)).toBe(false);
});

test("the popup says only where no other platform is known to scrape Instagram", () => {
  const only = SCHOOL_DIRECTORY.filter(({ slug }) => onlyInstagramReader(slug)).map(({ slug }) => slug);
  // Every listed school is a live one.
  expect(only).toHaveLength(23);
  expect(only).toEqual(expect.arrayContaining(["uwaterloo", "carleton", "nyu"]));
  // Another platform reads Instagram at these, or nobody has looked.
  for (const school of ["uwindsor", "utsg", "mcgill", "ubc", "ucf", "gmu"]) expect(onlyInstagramReader(school)).toBe(false);
});

test("scrolling down three screens of a list opens it; scrolling back up counts nothing", () => {
  let scrolled = 0;
  scrolled = addScrolledDown(scrolled, 0, 1500);
  scrolled = addScrolledDown(scrolled, 1500, 600);
  expect(scrolled).toBe(1500);
  expect(scrolledFarEnough(scrolled, 800)).toBe(false);
  scrolled = addScrolledDown(scrolled, 600, 1500);
  expect(scrolled).toBe(2400);
  expect(scrolledFarEnough(scrolled, 800)).toBe(true);
  expect(scrolledFarEnough(10_000, 0)).toBe(false);
});

test("it opens ten seconds after that, however often the visitor moves between the lists", () => {
  expect(signupPromptWaitMs(now, now)).toBe(10_000);
  expect(signupPromptWaitMs(now, now + 6_000)).toBe(4_000);
  expect(signupPromptWaitMs(now, now + 60_000)).toBe(0);
});

test("only the events, clubs and positions lists watch scrolling", () => {
  for (const page of ["/events", "/clubs/", "/positions"]) {
    expect(signupPromptWatchesScrollOn(page)).toBe(true);
  }
  for (const page of ["/", "/login", "/about", "/events/412", "/clubs/12", "/events/submit", "/profile"]) {
    expect(signupPromptWatchesScrollOn(page)).toBe(false);
  }
});

test("dismissing it is remembered in a cookie every school's subdomain shares", () => {
  const written = fakeBrowser("tmu.wat2do.io");
  expect(signupPromptDismissed()).toBe(false);
  markSignupPromptDismissed();
  expect(signupPromptDismissed()).toBe(true);
  expect(written[0]).toContain("domain=.wat2do.io");
  expect(written[0]).toContain(`max-age=${60 * 60 * 24 * 365}`);
});

test("closing runs the calendar either way, and remembers a dismissal", () => {
  fakeBrowser("uwaterloo.wat2do.io");
  const ran: string[] = [];
  const store = useSignupPromptStore.getState();

  store.open({ reason: "calendar", onClosed: () => ran.push("calendar") });
  useSignupPromptStore.getState().settle(true);
  expect(ran).toEqual(["calendar"]);
  expect(signupPromptDismissed()).toBe(false);

  store.open({ reason: "calendar", onClosed: () => ran.push("calendar again") });
  useSignupPromptStore.getState().settle(false);
  useSignupPromptStore.getState().settle(false);
  expect(ran).toEqual(["calendar", "calendar again"]);
  expect(signupPromptDismissed()).toBe(true);
  expect(useSignupPromptStore.getState().prompt).toBeNull();
});

test("the popup counts events on now or to come and fans posters of different events", () => {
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

test("the popup's posters are of different clubs while enough clubs have one", () => {
  const posters = (events: Event[]) =>
    signupPromptHighlights(events, now, 3).posters.map((poster) => poster.fallbackSrc);
  const ringette = [
    event(1, "Home opener", 1, "opener", "Ringette"),
    event(2, "Away game", 2, "away", "Ringette"),
    event(3, "Playoffs", 3, "playoffs", "Ringette"),
  ];
  const chess = event(4, "Blitz night", 4, "blitz", "Chess Club");

  expect(posters([...ringette, chess, event(5, "Bake sale", 5, "bake", "Bakers")])).toEqual([
    "opener",
    "blitz",
    "bake",
  ]);
  expect(posters([...ringette, chess])).toEqual(["opener", "blitz", "away"]);
});

test("its story names the same old price in every language", () => {
  for (const { code } of SUPPORTED_LANGUAGES) {
    const { auth } = JSON.parse(readFileSync(new URL(`../src/features/auth/locales/${code}.json`, import.meta.url), "utf8"));
    // Bengali and Persian write it in their own digits.
    expect(auth.signupPrompt.story.cost, code).toMatch(/180|১৮০|۱۸۰/);
  }
});

test("crawlers and automated browsers never see it", () => {
  const person = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile/15E148 Safari/604.1";
  expect(isAutomatedBrowser({ userAgent: person, webdriver: false })).toBe(false);
  expect(isAutomatedBrowser({ userAgent: person, webdriver: true })).toBe(true);
  expect(isAutomatedBrowser({ userAgent: "Mozilla/5.0 (compatible; Googlebot/2.1)", webdriver: false })).toBe(true);
  expect(isAutomatedBrowser({ userAgent: "Mozilla/5.0 HeadlessChrome/131.0", webdriver: false })).toBe(true);
});
