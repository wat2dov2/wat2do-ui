import { expect, test } from "@playwright/test";
import sharp from "sharp";
import socialPreviews from "../../backend/controlbox/social_previews.json" with { type: "json" };
import { buildEventShareCard, buildEventShareImage, eventSharePicturePath, eventStoryLooks } from "../src/features/events/lib/eventShareCard";
import {
  buildEventShareMessage,
  eventShareHref,
  eventShareText,
  eventShareTextForX,
  type EventShareMessage,
} from "../src/features/events/lib/eventShareText";
import { describeEventWhen } from "../src/features/events/lib/eventShareWhen";
import { eventShareWindowUrl } from "../src/features/events/lib/eventUrls";
import { fromPixels, hangWall, pinPrint, preparePoster, type Pixels } from "../src/features/events/lib/posterArtwork.server";
import { posterEdgePalette, posterPalette, schoolPalette } from "../src/features/events/lib/posterPalette.server";
import { shareApps } from "../src/features/events/lib/shareApps";
import type { School } from "../src/shared/api/schools.api";
import { contrastRatio } from "../src/shared/lib/schoolBranding";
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
      day: "8", beside: ["Dec", "Tue", "10 AM"], line: "Tue, Dec 8 · 10:00 AM-3:00 PM",
    });
    // November 4, 1:00 UTC is still the evening of today, the 3rd, in Waterloo.
    expect(when("en-US", ["2026-11-04T01:00:00Z", "2026-11-04T02:00:00Z"])?.line).toBe("Tue, Nov 3 · 8:00-9:00 PM");
    expect(when("en-US", ["2026-12-08T23:30:00Z", null])?.beside).toEqual(["Dec", "Tue", "6:30 PM"]);
    expect(when("en-US")).toBeNull();
  });

  test("a time nobody gave is not made up", () => {
    // An event with no start time is stored at local midnight.
    expect(when("en-US", ["2026-12-08T05:00:00Z", null])).toEqual({ day: "8", beside: ["Dec", "Tue"], line: "Tue, Dec 8" });
    expect(when("en-US", ["2026-12-08T05:00:00Z", "2026-12-09T04:59:00Z"])?.line).toBe("Tue, Dec 8");
  });

  test("a night that runs past midnight is one evening, and days in a row are a range", () => {
    expect(when("en-US", ["2026-12-09T03:00:00Z", "2026-12-09T07:00:00Z"])?.line).toBe("Tue, Dec 8 · 10:00 PM-2:00 AM");
    expect(when("en-US", ["2026-11-12T17:30:00Z", "2026-11-14T19:00:00Z"])).toMatchObject({
      day: "12-14", beside: ["Nov", "Thu-Sat", "12:30 PM"], line: "Thu, Nov 12 12:30 PM - Sat, Nov 14 2:00 PM",
    });
    expect(when("en-US", ["2026-11-29T05:00:00Z", "2026-12-04T04:59:00Z"])).toMatchObject({ day: "29", beside: ["Nov -", "Dec 3"] });
  });

  test("an event that comes back leads with its next date", () => {
    const week = (day: string): [string, string] => [`2026-${day}T23:00:00Z`, `2026-${day}T23:59:00Z`];
    expect(when("en-US", week("10-29"), week("11-05"), week("11-12"), week("11-19"))).toMatchObject({ day: "5", beside: ["Nov", "Thu", "6 PM"] });
  });

  test("French dates are written as Québec writes them", () => {
    expect(when("fr-CA", ["2026-12-08T15:00:00Z", "2026-12-08T20:00:00Z"])).toMatchObject({ day: "8", beside: ["déc.", "mar.", "10 h"], line: "Mar. 8 déc. · 10 h 00-15 h 00" });
    expect(when("fr-CA", ["2026-12-08T14:30:00Z", null])?.beside).toEqual(["déc.", "mar.", "9 h 30"]);
    expect(when("fr-CA", ["2026-12-01T15:00:00Z", null])?.line).toBe("Mar. 1er déc. · 10 h 00");
    expect(when("fr-CA", ["2026-12-01T15:00:00Z", "2026-12-03T17:00:00Z"])).toMatchObject({ day: "1-3", beside: ["déc.", "mar.-jeu.", "10 h"] });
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
    /** Links count 23, and a Chinese character or "…" counts 2. */
    const length = (text: string) => [...text.replace(url, "x".repeat(23))].reduce((sum, character) => sum + (/[\p{Script=Han}…]/u.test(character) ? 2 : 1), 0);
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

test.describe("Where an event is shared from", () => {
  const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)";
  const windows = "Mozilla/5.0 (Windows NT 10.0; Win64; x64)";

  test("Messages is offered only where a link opens it", () => {
    expect(shareApps(false, { userAgent: mac, languages: ["en-CA"] })[0]).toBe("messages");
    expect(shareApps(true, { userAgent: "Mozilla/5.0 (Linux; Android 16)", languages: ["en-CA"] })[0]).toBe("messages");
    expect(shareApps(false, { userAgent: windows, languages: ["en-CA"] })).not.toContain("messages");
  });

  test("a window with room for eight apps keeps the chat app its reader uses", () => {
    const eight = (userAgent: string, ...languages: string[]) => shareApps(false, { userAgent, languages }).slice(0, 8);
    expect(eight(windows, "en-CA")).toEqual(expect.arrayContaining(["wechat", "line"]));
    expect(eight(mac, "en-CA", "zh-CN").at(-1)).toBe("wechat");
    for (const language of ["ja", "th-TH", "zh-TW", "zh-Hant-TW"]) expect(eight(mac, "en-CA", language).at(-1)).toBe("line");
  });

  test("the code on a computer opens the event with its share window open", () => {
    expect(eventShareWindowUrl("https://umich.wat2do.io/events/65079")).toBe("https://umich.wat2do.io/events/65079?share=1");
  });

  test("the poster as a print lies between the other two looks, and an event without a poster has one", () => {
    expect(eventStoryLooks(buildEventShareCard(cafe, michigan, now))).toEqual(["title", "print", "poster"]);
    expect(eventStoryLooks(buildEventShareCard({ ...cafe, source_image_url: null }, michigan, now))).toEqual(["title"]);
  });
});

test.describe("An event's picture and its address", () => {
  test("the card says what the event is, in its school's language and colours", () => {
    expect(buildEventShareCard(cafe, michigan, now)).toEqual({
      colors: { primary: "#00274C", secondary: "#FFCB05" },
      posterUrl: cafe.source_image_url,
      leansLeft: true,
      cancelled: null,
      date: { day: "8", beside: ["Dec", "Tue", "10 AM"] },
      title: "FigMich Cafe ☕️",
      place: "UMSI Central",
      host: "Figma @ University of Michigan",
    });
    expect(buildEventShareCard({ ...cafe, cancelled: true }, michigan, now).cancelled).toBe("Cancelled");
    expect(buildEventShareCard({ ...cafe, cancelled: true }, laval, now)).toMatchObject({ cancelled: "Annulé", date: { beside: ["déc.", "mar.", "10 h"] } });
    expect(buildEventShareCard({ ...cafe, occurrences: [] } as Event, michigan, now).date).toBeNull();
  });

  test("a place is its building or venue, and one still to come is no place", () => {
    const place = (location: string | null) => buildEventShareCard({ ...cafe, location } as Event, michigan, now).place;
    expect(place("Nuvo Event Hall, 12 Main St, London")).toBe("Nuvo Event Hall");
    for (const unannounced of ["TBA", "Location TBD", "Shared after registration", " ", null]) expect(place(unannounced)).toBeNull();
  });

  test("a link preview is described to every site, on the school's own host", () => {
    const image = buildEventShareImage(cafe, michigan, now);
    expect(image).toEqual({
      url: expect.stringMatching(/^https:\/\/umich\.wat2do\.io\/events\/65079\/share\.jpg\?v=[0-9a-f]{12}$/),
      alt: "FigMich Cafe ☕️ · Tue, Dec 8 · 10:00 AM-3:00 PM · UMSI Central · Figma @ University of Michigan",
      width: socialPreviews.width,
      height: socialPreviews.height,
      type: "image/jpeg",
    });
  });

  test("its version changes exactly when what it draws does", () => {
    const path = (event: Event, school = michigan, asOf = now) => eventSharePicturePath(event.id, buildEventShareCard(event, school, asOf), "poster");
    const current = path(cafe);
    expect(current).toMatch(/^\/events\/65079\/story\.jpg\?look=poster&v=[0-9a-f]{12}$/);
    // Nothing drawn changes with the hour, or with a field the picture does not show.
    expect(path(cafe, michigan, new Date("2026-12-08T14:00:00Z"))).toBe(current);
    expect(path({ ...cafe, description: "New words" } as Event)).toBe(current);
    expect(path({ ...cafe, club_logo_url: null } as Event)).toBe(current);
    for (const changed of [
      path({ ...cafe, title: "FigMich Café" }),
      path({ ...cafe, location: "North Quad" }),
      path({ ...cafe, source_image_url: "https://media.wat2do.io/event-images/new.jpg" }),
      path({ ...cafe, occurrences: dates(["2026-12-09T15:00:00Z", "2026-12-09T20:00:00Z"]) } as Event),
      path({ ...cafe, cancelled: true }),
      path({ ...cafe, club: "Figma" } as Event),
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
    const { width, height } = (await preparePoster(poster, false)).info;
    return { width, height };
  };

  test("a video frame loses its bars", async () => {
    const above = await sizeOf(await onBlack(720, 1280, { width: 720, height: 900, left: 0, top: 190 }));
    expect(above.width).toBe(720);
    expect(above.height).toBeLessThanOrEqual(900);
    expect(above.height).toBeGreaterThan(860);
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

  const picture = { width: 1080, height: 1920 };
  const at = ({ data, info }: Pixels, x: number, y: number) => [...data.subarray((y * info.width + x) * info.channels, (y * info.width + x) * info.channels + 3)];
  const stripes = async () => sharp(await solid(800, 1000, "#ff0000")).composite([{ input: await solid(800, 100, "#0000ff"), left: 0, top: 0 }, { input: await solid(800, 100, "#00ff00"), left: 0, top: 900 }]).png().toBuffer();

  test("a print shows the whole poster inside its white edge, turned, with its shadow on the ground", async () => {
    const pinned = await pinPrint(await preparePoster(await stripes(), false), { x: 540, y: 800, width: 800, height: 1000, degrees: 2, border: 14, scale: 1 }, picture, "#808080");
    expect(pinned.info).toMatchObject({ ...picture, channels: 3 });
    // The poster's first and last colours are both there, and its corner is lifted by the turn.
    expect(at(pinned, 540, 320)).toEqual([0, 0, 255]);
    expect(at(pinned, 540, 1280)).toEqual([0, 255, 0]);
    expect(at(pinned, 540, 800)).toEqual([255, 0, 0]);
    expect(at(pinned, 540, 306)).toEqual([255, 255, 255]);
    expect(at(pinned, 170, 296)).toEqual([255, 255, 255]);
    expect(at(pinned, 910, 296)).not.toEqual([255, 255, 255]);
    expect(at(pinned, 5, 5)).toEqual([128, 128, 128]);
    expect(at(pinned, 540, 1325)[0]).toBeLessThan(120);
  });

  test("a poster on the wall is whole, and its colours run out into the ground", async () => {
    const poster = await preparePoster(await stripes(), false);
    const hung = await hangWall(poster, { top: 200, width: 900, height: 1125 }, picture, "#102030");
    expect(hung.info).toMatchObject({ ...picture, channels: 3 });
    expect(at(hung, 540, 240)).toEqual([0, 0, 255]);
    expect(at(hung, 540, 1290)).toEqual([0, 255, 0]);
    // Its own soft copy is behind it, and the ground takes over below.
    expect(at(hung, 20, 700)[0]).toBeGreaterThan(200);
    expect(at(hung, 540, 1400)).toEqual([16, 32, 48]);
  });

  test("a cancelled event's poster is grey", async () => {
    const { data, info } = await preparePoster(await solid(80, 100, "#ff0000"), true);
    const [red, green, blue] = at({ data, info }, 40, 50);
    expect(Math.max(red, green, blue) - Math.min(red, green, blue)).toBeLessThanOrEqual(2);
  });

  test("its colours always read: the date and the words stand out from the ground the poster gives", async () => {
    const school = { primary: "#4F2683", secondary: "#C9B7E8" };
    for (const colours of [["#ff0000", "#0000ff"], ["#ffee00", "#222222"], ["#00aa55", "#ffffff"], ["#101010", "#d04010"], ["#eeeeee", "#999999"], ["#ffc0cb", "#40e0d0"]]) {
      const poster = await preparePoster(await sharp(await solid(400, 500, colours[0])).composite([{ input: await solid(400, 160, colours[1]), left: 0, top: 170 }]).png().toBuffer(), false);
      const palette = await posterPalette(poster, school);
      const edge = await posterEdgePalette(poster, palette);
      for (const { ground, accent, ink } of [palette, edge]) {
        expect(contrastRatio(accent, ground), `${colours}: ${accent} on ${ground}`).toBeGreaterThanOrEqual(3.5);
        expect(contrastRatio(ink, ground), `${colours}: ${ink} on ${ground}`).toBeGreaterThanOrEqual(4.5);
      }
      expect(edge.dark).toBe(true);
      // The same poster always gets the same colours, or its picture would change behind its address.
      expect(await posterPalette(poster, school)).toEqual(palette);
    }
    const grey = await posterPalette(await preparePoster(await fromPixels(await preparePoster(await stripes(), true)).png().toBuffer(), false), school);
    expect(schoolPalette(school)).toEqual({ ground: "#4F2683", accent: "#C9B7E8", ink: "#FFFFFF", dark: true });
    // A grey poster takes the school's hue: a purple has more blue than red, and more red than green.
    const [red, green, blue] = [1, 3, 5].map((start) => parseInt(grey.ground.slice(start, start + 2), 16));
    expect(blue).toBeGreaterThan(red);
    expect(red).toBeGreaterThan(green);
  });
});
