import { expect, test } from "@playwright/test";
import sharp from "sharp";
import socialPreviews from "../../backend/controlbox/social_previews.json" with { type: "json" };
import { buildEventShareCard, buildEventShareImage, eventSharePicturePath } from "../src/features/events/lib/eventShareCard";
import {
  buildEventShareMessage,
  eventShareHref,
  eventShareText,
  eventShareTextForX,
  type EventShareMessage,
} from "../src/features/events/lib/eventShareText";
import { describeEventWhen } from "../src/features/events/lib/eventShareWhen";
import { layPoster, trimPosterBars } from "../src/features/events/lib/posterArtwork.server";
import type { School } from "../src/shared/api/schools.api";
import type { Event } from "../src/shared/types";

const now = new Date("2026-11-03T17:00:00Z");
const michigan: School = {
  slug: "umich", name: "University of Michigan", primary_color: "#00274C", secondary_color: "#FFCB05", timezone: "America/Detroit", language: "en",
};
const laval: School = { ...michigan, slug: "ulaval", name: "Université Laval", timezone: "America/Toronto", language: "fr" };

/** Occurrences from pairs of ISO times, in UTC. */
const dates = (...pairs: [string, string | null][]) => pairs.map(([dtstart_utc, dtend_utc]) => ({ dtstart_utc, dtend_utc }));
const cafe = {
  id: 65079,
  school: "umich",
  title: "FigMich Cafe ☕️",
  location: "UMSI Central",
  club: "Figma @ University of Michigan",
  club_logo_url: "https://media.wat2do.io/clubs/figma.jpg",
  source_image_url: "https://media.wat2do.io/event-images/cafe.jpg",
  cancelled: false,
  occurrences: dates(["2026-12-08T15:00:00Z", "2026-12-08T20:00:00Z"]),
} as Event;

test.describe("When a shared event is", () => {
  const when = (locale: string, ...pairs: [string, string | null][]) => describeEventWhen({ occurrences: dates(...pairs) }, "America/Toronto", locale, now);

  test("names the day, never today, on the school's own clock", () => {
    expect(when("en-US", ["2026-12-08T15:00:00Z", "2026-12-08T20:00:00Z"])).toEqual({
      day: "Dec 8", detail: "Tuesday · 10:00 AM-3:00 PM", line: "Tue, Dec 8 · 10:00 AM-3:00 PM", moreDates: 0,
    });
    // November 4, 1:00 UTC is still the evening of today, the 3rd, in Waterloo.
    expect(when("en-US", ["2026-11-04T01:00:00Z", "2026-11-04T02:00:00Z"])?.line).toBe("Tue, Nov 3 · 8:00-9:00 PM");
    expect(when("en-US", ["2026-12-08T23:30:00Z", null])?.detail).toBe("Tuesday · 6:30 PM");
    expect(when("en-US")).toBeNull();
  });

  test("a time nobody gave is not made up", () => {
    // An event with no start time is stored at local midnight.
    expect(when("en-US", ["2026-12-08T05:00:00Z", null])?.line).toBe("Tue, Dec 8");
    expect(when("en-US", ["2026-12-08T05:00:00Z", "2026-12-09T04:59:00Z"])?.line).toBe("Tue, Dec 8");
  });

  test("a night that runs past midnight is one evening, and days in a row are a range", () => {
    expect(when("en-US", ["2026-12-09T03:00:00Z", "2026-12-09T07:00:00Z"])?.line).toBe("Tue, Dec 8 · 10:00 PM-2:00 AM");
    expect(when("en-US", ["2026-11-12T17:30:00Z", "2026-11-14T19:00:00Z"])).toMatchObject({
      day: "Nov 12-14", detail: "Thu 12:30 PM - Sat 2:00 PM", line: "Thu, Nov 12 12:30 PM - Sat, Nov 14 2:00 PM",
    });
    expect(when("en-US", ["2026-11-29T05:00:00Z", "2026-12-04T04:59:00Z"])?.day).toBe("Nov 29 - Dec 3");
  });

  test("an event that comes back leads with its next date and counts the ones after it", () => {
    const week = (day: string): [string, string] => [`2026-${day}T23:00:00Z`, `2026-${day}T23:59:00Z`];
    expect(when("en-US", week("10-29"), week("11-05"), week("11-12"), week("11-19"))).toMatchObject({ day: "Nov 5", moreDates: 2 });
  });

  test("French dates are written as Québec writes them", () => {
    expect(when("fr-CA", ["2026-12-08T15:00:00Z", "2026-12-08T20:00:00Z"])).toMatchObject({ day: "8 déc.", detail: "Mardi · 10 h 00-15 h 00" });
    expect(when("fr-CA", ["2026-12-01T15:00:00Z", null])?.line).toBe("Mar. 1er déc. · 10 h 00");
    expect(when("fr-CA", ["2026-12-01T15:00:00Z", "2026-12-03T17:00:00Z"])?.day).toBe("1er-3 déc.");
    expect(when("fr-CA", ["2026-12-11T15:00:00Z", null])?.day).toBe("11 déc.");
  });
});

test.describe("What is said about a shared event", () => {
  const voice = { timeZone: "America/Detroit", locale: "en-US", cancelledLabel: "Cancelled" };
  const url = "https://umich.wat2do.io/events/65079";
  const message = buildEventShareMessage(cafe, voice, now);

  test("title, date and time, place, host, then the link on the school's own host, without emoji", () => {
    expect(eventShareText(message)).toBe(["FigMich Cafe", "Tue, Dec 8 · 10:00 AM-3:00 PM", "UMSI Central", "Figma @ University of Michigan", url].join("\n"));
  });

  test("only what the event has is said", () => {
    const bare = { ...cafe, title: "🎉🎉", location: " ", club: null, occurrences: [] } as unknown as Event;
    // A title that is only emoji is still the event's name.
    expect(eventShareText(buildEventShareMessage(bare, voice, now))).toBe(`🎉🎉\n${url}`);
    expect(buildEventShareMessage({ ...cafe, cancelled: true }, voice, now).facts[0]).toBe("Cancelled · Tue, Dec 8 · 10:00 AM-3:00 PM");
  });

  test("a post on X fits 280 characters, counted as X counts them, and keeps the date and the link", () => {
    /** Links count 23, and Chinese, Japanese and Korean characters count 2. */
    const length = (text: string) => [...text.replace(url, "x".repeat(23))].reduce((sum, character) => sum + (/[\u{0}-\u{10ff}\u{2000}-\u{200d}\u{2010}-\u{201f}\u{2032}-\u{2037}]/u.test(character) ? 1 : 2), 0);
    const post = (changes: Partial<EventShareMessage>) => eventShareTextForX({ ...message, ...changes });
    expect(post({})).toBe(eventShareText(message));

    const [when, place, host] = message.facts;
    const noHost = post({ title: "T".repeat(200) });
    expect(noHost).toBe(["T".repeat(200), when, place, url].join("\n"));
    const noPlace = post({ title: "T".repeat(220) });
    expect(noPlace).toBe(["T".repeat(220), when, url].join("\n"));
    const cut = post({ title: "T".repeat(300) });
    expect(cut).toMatch(/^T+…\n/);
    expect(cut.endsWith(`${when}\n${url}`)).toBe(true);
    const chinese = post({ title: "迎新活动".repeat(40), facts: [when, place, host] });
    for (const text of [noHost, noPlace, cut, chinese]) expect(length(text)).toBeLessThanOrEqual(280);
    expect(length(cut)).toBeGreaterThanOrEqual(278);
  });

  test("a club's Instagram handle never names whoever has it on X", () => {
    expect(eventShareTextForX({ ...message, facts: ["Tue, Dec 8", "@swe.umich"] })).toContain("\nswe.umich\n");
    // An "@" that names nobody stays.
    expect(eventShareTextForX(message)).toContain("Figma @ University of Michigan");
    expect(eventShareText({ ...message, facts: ["@swe.umich"] })).toContain("@swe.umich");
  });

  test("every app opens on the whole message, but Facebook, which takes only the link", () => {
    const words = eventShareText(message);
    const query = (href: string, name: string) => new URL(href).searchParams.get(name);
    expect(query(eventShareHref("whatsapp", message), "text")).toBe(words);
    expect(query(eventShareHref("x", message), "text")).toBe(words);
    expect(query(eventShareHref("linkedin", message), "text")).toBe(words);
    expect(query(eventShareHref("linkedin", message), "shareActive")).toBe("true");
    expect(query(eventShareHref("facebook", message), "u")).toBe(url);
    expect(query(eventShareHref("line", message), "url")).toBe(url);
    expect(query(eventShareHref("line", message), "text")).toBe(words.replace(`\n${url}`, ""));
    expect(eventShareHref("email", message)).toBe(`mailto:?subject=FigMich%20Cafe&body=${encodeURIComponent(words)}`);
    expect(eventShareHref("messages", message)).toBe(`sms:?&body=${encodeURIComponent(words)}`);
  });
});

test.describe("An event's picture and its address", () => {
  test("the card says what the event is, in its school's language and colours", () => {
    expect(buildEventShareCard(cafe, michigan, now)).toEqual({
      colors: { primary: "#00274C", secondary: "#FFCB05" },
      posterUrl: cafe.source_image_url,
      cancelled: false,
      headline: "Dec 8",
      detail: "Tuesday · 10:00 AM-3:00 PM",
      moreDates: null,
      title: "FigMich Cafe ☕️",
      place: "UMSI Central",
      host: { name: "Figma @ University of Michigan", logoUrl: cafe.club_logo_url },
      siteLine: "umich.wat2do.io",
    });
    expect(buildEventShareCard({ ...cafe, cancelled: true }, michigan, now)).toMatchObject({ headline: "Cancelled", detail: "Tue, Dec 8 · 10:00 AM-3:00 PM" });
    expect(buildEventShareCard({ ...cafe, cancelled: true }, laval, now)).toMatchObject({ headline: "Annulé", detail: "Mar. 8 déc. · 10 h 00-15 h 00" });
    const weekly = { ...cafe, occurrences: dates(["2026-11-05T23:00:00Z", null], ["2026-11-12T23:00:00Z", null], ["2026-11-19T23:00:00Z", null]) } as Event;
    expect(buildEventShareCard(weekly, michigan, now).moreDates).toBe("+2 dates");
  });

  test("a link preview is described to every site, on the school's own host", () => {
    const image = buildEventShareImage(cafe, michigan, now);
    expect(image).toEqual({
      url: expect.stringMatching(/^https:\/\/umich\.wat2do\.io\/events\/65079\/share\.jpg\?v=[0-9a-f]{12}$/),
      alt: "FigMich Cafe ☕️ · Dec 8 · Tuesday · 10:00 AM-3:00 PM · UMSI Central · Figma @ University of Michigan",
      width: socialPreviews.width,
      height: socialPreviews.height,
      type: "image/jpeg",
    });
  });

  test("its version changes exactly when what it draws does", () => {
    const path = (event: Event, school = michigan, asOf = now) => eventSharePicturePath(event.id, buildEventShareCard(event, school, asOf), "story.jpg");
    const current = path(cafe);
    // Nothing drawn changes with the hour, or with a field the picture does not show.
    expect(path(cafe, michigan, new Date("2026-12-08T14:00:00Z"))).toBe(current);
    expect(path({ ...cafe, description: "New words" } as Event)).toBe(current);
    for (const changed of [
      path({ ...cafe, title: "FigMich Café" }),
      path({ ...cafe, location: "North Quad" }),
      path({ ...cafe, source_image_url: "https://media.wat2do.io/event-images/new.jpg" }),
      path({ ...cafe, occurrences: dates(["2026-12-09T15:00:00Z", "2026-12-09T20:00:00Z"]) } as Event),
      path({ ...cafe, cancelled: true }),
      path({ ...cafe, club_logo_url: null } as Event),
      path(cafe, { ...michigan, primary_color: "#000000" }),
    ]) expect(changed).not.toBe(current);
  });
});

test.describe("Posters in shared pictures", () => {
  const solid = (width: number, height: number, background: string) => sharp({ create: { width, height, channels: 3, background } }).png().toBuffer();
  /** `inner` laid on a larger black picture. */
  const onBlack = async (width: number, height: number, inner: { width: number; height: number; left: number; top: number; background?: string }) =>
    sharp(await solid(width, height, "#000000"))
      .composite([{ input: await solid(inner.width, inner.height, inner.background ?? "#f2f0ea"), left: inner.left, top: inner.top }])
      .png()
      .toBuffer();
  const sizeOf = async (poster: Buffer) => {
    const { width, height } = await trimPosterBars(poster);
    return { width, height };
  };

  test("a video frame loses its bars", async () => {
    const above = await sizeOf(await onBlack(1080, 1920, { width: 1080, height: 1350, left: 0, top: 285 }));
    expect(above.width).toBe(1080);
    expect(above.height).toBeLessThanOrEqual(1350);
    expect(above.height).toBeGreaterThan(1300);
    const beside = await sizeOf(await onBlack(1200, 900, { width: 700, height: 900, left: 250, top: 0 }));
    expect(beside.height).toBe(900);
    expect(beside.width).toBeLessThanOrEqual(700);
  });

  test("a poster designed on black, or with a frame of its own, keeps all of it", async () => {
    // Artwork that never spans the poster, as a club night's.
    expect(await sizeOf(await onBlack(1080, 1350, { width: 600, height: 500, left: 240, top: 400, background: "#ffcc00" }))).toEqual({ width: 1080, height: 1350 });
    // Black above and a strip of text at the foot: black at one end alone is no bar.
    expect(await sizeOf(await onBlack(1080, 1350, { width: 1080, height: 1200, left: 0, top: 150 }))).toEqual({ width: 1080, height: 1350 });
    const framed = sharp(await solid(1080, 1350, "#ffffff")).composite([{ input: await solid(1040, 1310, "#101010"), left: 20, top: 20 }]).png().toBuffer();
    expect(await sizeOf(await framed)).toEqual({ width: 1080, height: 1350 });
    expect(await sizeOf(await solid(1080, 1080, "#000000"))).toEqual({ width: 1080, height: 1080 });
  });

  test("a poster is shown whole, over a dim copy of itself where its shape leaves a gap", async () => {
    const wide = { data: await solid(1000, 500, "#ff0000"), width: 1000, height: 500 };
    const part = await sharp(await layPoster(wide, { width: 504, height: 630 }, false)).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    expect(part.info).toMatchObject({ width: 504, height: 630 });
    const red = (y: number) => part.data[(y * 504 + 252) * 3];
    // 504 x 252, in the middle.
    expect(red(315)).toBe(255);
    expect(red(195)).toBe(255);
    expect(red(20)).toBeLessThan(200);
    expect(red(20)).toBeGreaterThan(160);

    const cancelled = await sharp(await layPoster(wide, { width: 504, height: 630 }, true)).removeAlpha().raw().toBuffer();
    const [r, g, b] = cancelled.subarray((315 * 504 + 252) * 3);
    expect(Math.max(r, g, b) - Math.min(r, g, b)).toBeLessThanOrEqual(2);
  });
});
