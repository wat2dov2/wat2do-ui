import { expect, test } from "@playwright/test";
import type { Metadata } from "next";
import sharp from "sharp";
import socialPreviews from "../../backend/controlbox/social_previews.json" with { type: "json" };
import type { School } from "../src/shared/api/schools.api";
import {
  BRAND_SHARE_IMAGE,
  buildBrandStructuredData,
  buildRecordPageMetadata,
  buildSchoolListIntro,
  buildSchoolPageMetadata,
  formatListUpdatedOn,
  hostServesSchool,
  selectSeoImage,
  type RecordFacts,
  type RecordPage,
  type SchoolPage,
} from "../src/shared/lib/seo";

const image = {
  url: "https://uwaterloo.wat2do.io/og-image.png?v=abc",
  alt: "University of Waterloo · 195 upcoming events · Wat2Do",
};
const school = (slug: string, name: string, city: string | null, language: School["language"] = "en"): School => ({
  slug, name, city, language, primary_color: "#000000", secondary_color: "#FED34C", timezone: "America/Toronto", hidden: false,
});
const waterloo = school("uwaterloo", "University of Waterloo", "Waterloo");
const montreal = school("udem", "Université de Montréal", "Montréal", "fr");
const pages: SchoolPage[] = ["events", "clubs", "positions", "landing"];

/** The title, description, canonical, Open Graph locale and robots index a page's metadata declares. */
function read(metadata: Metadata) {
  return {
    title: (metadata.title as { absolute: string }).absolute,
    description: metadata.description,
    canonical: metadata.alternates?.canonical,
    locale: (metadata.openGraph as { locale?: string }).locale,
    index: (metadata.robots as { index: boolean }).index,
  };
}

/** What a school page declares, its robots index aside. */
function snippet(page: SchoolPage, record: School | null, slug = record?.slug ?? "uwaterloo") {
  const { title, description, canonical, locale } = read(buildSchoolPageMetadata({ page, school: slug, schoolRecord: record, image, index: true }));
  return { title, description, canonical, locale };
}

/** What an event's or club's page declares. */
function recordSnippet(page: RecordPage, record: RecordFacts, schoolRecord: School | null, index = true) {
  const path = page === "event" ? "/events/7" : "/clubs/3";
  return read(buildRecordPageMetadata({ page, record, school: schoolRecord?.slug ?? "uwaterloo", schoolRecord, path, image, index }));
}

test("Waterloo's pages say what a student gets there, on the school's own host", () => {
  expect(snippet("events", waterloo)).toEqual({
    title: "University of Waterloo Networking and Social Opportunities",
    description: "University of Waterloo club events in one place: free food, parties, workshops, career nights and more things to do around Waterloo. Updated daily.",
    canonical: "https://uwaterloo.wat2do.io/events",
    locale: "en_US",
  });
  expect(snippet("clubs", waterloo)).toMatchObject({
    title: "University of Waterloo Clubs & Student Groups | Wat2Do",
    canonical: "https://uwaterloo.wat2do.io/clubs",
  });
  expect(snippet("positions", waterloo)).toMatchObject({
    title: "University of Waterloo Club Positions & Exec Roles | Wat2Do",
    canonical: "https://uwaterloo.wat2do.io/positions",
  });
  expect(snippet("landing", waterloo)).toMatchObject({
    title: "Every University of Waterloo Event in One Place | Wat2Do",
    canonical: "https://uwaterloo.wat2do.io/landing",
  });
});

test("French schools get French titles and descriptions, with the article elided before a vowel", () => {
  expect(snippet("events", montreal)).toEqual({
    title: "Événements et activités à l'Université de Montréal | Wat2Do",
    description: "Les événements des clubs de l'Université de Montréal au même endroit : bouffe gratuite, partys, ateliers, soirées réseautage et plus. Mis à jour chaque jour.",
    canonical: "https://udem.wat2do.io/events",
    locale: "fr_CA",
  });
  expect(snippet("clubs", montreal).title).toBe("Clubs et associations de l'Université de Montréal | Wat2Do");
  expect(snippet("positions", montreal).title).toBe("Postes dans les clubs de l'Université de Montréal | Wat2Do");
  expect(snippet("landing", montreal).title).toBe("Tous les événements de l'Université de Montréal | Wat2Do");

  const memorial = school("mun", "Memorial University of Newfoundland", "St. John's", "fr");
  expect(snippet("events", memorial).title).toBe("Événements à Memorial University of Newfoundland | Wat2Do");
});

test("a long school name falls back to a shorter title instead of running past the limit", () => {
  const mit = school("mit", "Massachusetts Institute of Technology", "Cambridge");
  expect(snippet("events", mit).title).toBe("Massachusetts Institute of Technology Events | Wat2Do");
  expect(snippet("positions", mit).title).toBe("Massachusetts Institute of Technology Club Roles | Wat2Do");
  // A school without a city keeps the campus wording.
  expect(snippet("events", school("x", "Brock University", null)).description).toBe(
    "Brock University club events in one place: free food, parties, workshops, career nights and more things to do on campus. Updated daily.",
  );
});

test("a school the directory cannot return keeps English copy under its slug", () => {
  expect(snippet("events", null, "uwaterloo")).toMatchObject({
    title: "uwaterloo Networking and Social Opportunities",
    canonical: "https://uwaterloo.wat2do.io/events",
    locale: "en_US",
  });
});

test("every school's copy fits a search result, with no live counts, stock verbs or em dashes", () => {
  const names: Array<[string, School["language"]]> = [
    ["Brock University", "en"], ["Carleton University", "en"], ["Columbia University", "en"],
    ["Concordia University", "en"], ["Cornell University", "en"], ["Dalhousie University", "en"],
    ["Massachusetts Institute of Technology", "en"], ["McGill University", "en"], ["McMaster University", "en"],
    ["Memorial University of Newfoundland", "fr"], ["New York University", "en"], ["OCAD University", "en"],
    ["Ontario Tech University", "en"], ["Queen's University", "en"], ["Simon Fraser University", "en"],
    ["Toronto Metropolitan University", "en"], ["University of Alberta", "en"], ["University of British Columbia", "en"],
    ["University of Calgary", "en"], ["University of California, Berkeley", "en"], ["University of Guelph", "en"],
    ["University of Manitoba", "en"], ["University of Michigan", "en"], ["University of Ottawa", "en"],
    ["University of Pennsylvania", "en"], ["University of Saskatchewan", "en"], ["University of Toronto Mississauga", "en"],
    ["University of Toronto Scarborough", "en"], ["University of Toronto St. George", "en"], ["University of Waterloo", "en"],
    ["University of Western Ontario", "en"], ["University of Windsor", "en"], ["Université de Montréal", "fr"],
    ["Université du Québec à Montréal", "fr"], ["Université Laval", "fr"], ["Wilfrid Laurier University", "en"],
    ["York University", "en"],
  ];
  for (const [name, language] of names) {
    for (const page of pages) {
      const { title, description } = snippet(page, school("x", name, "Toronto", language));
      expect(title.length, title).toBeLessThanOrEqual(socialPreviews.title_max_characters);
      expect(description!.length, description!).toBeLessThanOrEqual(socialPreviews.description_max_characters);
      expect(title.replaceAll("Wat2Do", ""), title).not.toMatch(/\d/);
      expect(`${title} ${description}`, title).not.toMatch(/\b(Discover|Explore|Browse)\b|\u2014/i);
    }
  }
});

test("an event's or club's page names it, then its school, in the school's language", () => {
  const boardGames: RecordFacts = { name: "Board Game Social", details: ["MC Comfy Lounge", "Board Games Club"] };
  expect(recordSnippet("event", boardGames, waterloo)).toEqual({
    title: "Board Game Social at University of Waterloo | Wat2Do",
    description: "Board Game Social at University of Waterloo: MC Comfy Lounge, Board Games Club. Dates, times, place, cost and how to attend on Wat2Do.",
    canonical: "https://uwaterloo.wat2do.io/events/7",
    locale: "en_US",
    index: true,
  });
  // An event's own words open its description; words too few to say much are followed by what the page holds.
  expect(recordSnippet("event", { ...boardGames, description: "  Pizza and\nboard games. " }, waterloo).description)
    .toBe("Pizza and board games. Dates, times, place, cost and how to attend on Wat2Do.");
  expect(recordSnippet("club", { name: "Film Club", details: [] }, school("ocad", "OCAD University", "Toronto")).title)
    .toBe("Film Club Events and Positions at OCAD University | Wat2Do");
  expect(recordSnippet("club", { name: "Board Games Club", details: ["Games & Recreation"] }, waterloo)).toMatchObject({
    title: "Board Games Club at University of Waterloo | Wat2Do",
    description: "Board Games Club at University of Waterloo, a student club in Games & Recreation: its upcoming events, open exec roles and where to follow it. Updated daily.",
  });

  // udem's pages were en_US with English copy ("Club De Course at Université de Montréal", "Find upcoming events").
  expect(recordSnippet("event", { name: "Club De Course", details: ["CEPSUM"] }, montreal)).toEqual({
    title: "Club De Course à l'Université de Montréal | Wat2Do",
    description: "Club De Course à l'Université de Montréal : CEPSUM. Dates, heures, lieu, prix et inscription sur Wat2Do.",
    canonical: "https://udem.wat2do.io/events/7",
    locale: "fr_CA",
    index: true,
  });
  expect(recordSnippet("club", { name: "REDIH", details: ["Academics & Science"] }, montreal)).toEqual({
    title: "REDIH à l'Université de Montréal | Wat2Do",
    description: "REDIH à l'Université de Montréal : ses prochains événements, ses postes ouverts et où le suivre. Mis à jour chaque jour.",
    canonical: "https://udem.wat2do.io/clubs/3",
    locale: "fr_CA",
    index: true,
  });
});

test("an event's or club's title drops its decoration and falls back to fit, cut at a word only as a last resort", () => {
  const event = (name: string) => recordSnippet("event", { name, details: [] }, school("columbia", "Columbia University", "New York")).title;
  expect(event("CMTS Dogfight Tech Week & Performances")).toBe("CMTS Dogfight Tech Week & Performances | Wat2Do");
  expect(event("🎄✨ Holiday Party ✨ #UWaterloo")).toBe("Holiday Party UWaterloo at Columbia University | Wat2Do");
  expect(event("Spring Gala \u2014 Tickets")).toBe("Spring Gala - Tickets at Columbia University | Wat2Do");
  expect(event("🎉🎉")).toBe("Event at Columbia University | Wat2Do");
  // Flags go too, and an "@" inside a name reads as "at" (G5 and C2 on 12-10: "🇺🇦 Ukraine@MIT 🇺🇦", "180 Degrees Consulting @ UofA", "🐟").
  const club = (name: string, record: School) => recordSnippet("club", { name, details: [] }, record).title;
  const mit = school("mit", "Massachusetts Institute of Technology", "Cambridge");
  expect(club("🇺🇦 Ukraine@MIT 🇺🇦", mit)).toBe("Ukraine at MIT | Wat2Do");
  expect(club("180 Degrees Consulting @ UofA", school("ualberta", "University of Alberta", "Edmonton"))).toBe("180 Degrees Consulting at UofA | Wat2Do");
  expect(club("🐟", school("ubc", "University of British Columbia", "Vancouver"))).toBe("Club at University of British Columbia | Wat2Do");
  expect(club("🏴󠁧󠁢󠁳󠁣󠁴󠁿", montreal)).toBe("Club à l'Université de Montréal | Wat2Do");
  expect(club("Club@UdeM", montreal)).toBe("Club à UdeM à l'Université de Montréal | Wat2Do");
  const long = event("The Annual Interdisciplinary Undergraduate Research Symposium and Poster Showcase");
  expect(long).toBe("The Annual Interdisciplinary Undergraduate Research…");
  expect(recordSnippet("club", { name: "@redih.udem", details: [] }, montreal).title).toBe("redih.udem à l'Université de Montréal | Wat2Do");
  expect(recordSnippet("club", { name: "Ciné", details: [] }, school("uqam", "UQAM", "Montréal", "fr")).title)
    .toBe("Ciné : événements et postes à l'UQAM | Wat2Do");
  for (const name of ["A", "Board Games Club", "Waterloo Undergraduate Student Association Board Game Night Extravaganza Plus"]) {
    for (const page of ["event", "club"] as const) {
      for (const record of [waterloo, montreal, school("mit", "Massachusetts Institute of Technology", "Cambridge")]) {
        const { title, description } = recordSnippet(page, { name, details: ["Games & Recreation"] }, record);
        expect(title.length, title).toBeLessThanOrEqual(socialPreviews.title_max_characters);
        expect(description!.length, description!).toBeLessThanOrEqual(socialPreviews.description_max_characters);
        expect(`${title} ${description}`, title).not.toMatch(/\b(Discover|Explore|Browse)\b|\u2014/i);
      }
    }
  }
});

test("an event's own words become a clean search snippet: whole sentences, no emoji, hashtags, import labels or relative days", () => {
  const snippet = (description: string, record: School = waterloo) =>
    recordSnippet("event", { name: "Board Game Social", details: ["MC Comfy Lounge"], description }, record).description!;
  // A directory agent's listing block gives way to its summary, whole sentences within 160 characters.
  expect(snippet("Kind: event\nTitle: Free Breakfast Club\nWhen: 2026-10-22T08:30 to 2026-10-22T11:00\nWhere: The Wing\nHost: CUSA\nDescription: Free weekly breakfast snacks from CUSA, including fresh fruit, granola bars, cereal, oatmeal, yogurt and cheese. Held Mondays and Thursdays until December 18, 2026, with no registration mentioned."))
    .toBe("Free weekly breakfast snacks from CUSA, including fresh fruit, granola bars, cereal, oatmeal, yogurt and cheese.");
  expect(snippet("😃 HOMEROOM DECEMBER WEEK EVENTS ARE HERE! 🥳 😮 All activities are ✨FREE✨ and open to every student \u2014 no sign-up needed. #homeroom #concordia"))
    .toBe("HOMEROOM DECEMBER WEEK EVENTS ARE HERE! All activities are FREE and open to every student - no sign-up needed.");
  // A sentence naming a relative day goes stale in a cached page, so it is left out.
  expect(snippet("Breakfast Club is BACK!\n\nStarting this Tuesday September 22nd (Tomorrow!) we serve free breakfast in the SUB lobby. Fruit, bagels and coffee for everyone who stops by."))
    .toBe("Breakfast Club is BACK! Fruit, bagels and coffee for everyone who stops by.");
  // "p.m." and "Dec." end no sentence, and a skin tone goes with its emoji.
  expect(snippet("Find us Thursdays from 6-9 p.m. in MWS 211 and on Dec. 4 in GSB 407 for all your trivia fun! 👋🏻 Bring a friend."))
    .toBe("Find us Thursdays from 6-9 p.m. in MWS 211 and on Dec. 4 in GSB 407 for all your trivia fun! Bring a friend.");
  // Too little before a long sentence: the long one is cut at a word instead.
  expect(snippet(`Update! ${"Our weekly tutoring sessions move to the library for the rest of the term, with snacks and quiet rooms ".repeat(2)}for all.`))
    .toMatch(/^Update! Our weekly tutoring sessions move to the library .*…$/);
  expect(snippet("MORE DONK WORKSHOPS COMING!! Baby ALICE @alxcekim teaching some flirty/flowy choreo in Walker Memorial, open to all levels."))
    .toBe("MORE DONK WORKSHOPS COMING!! Baby ALICE alxcekim teaching some flirty/flowy choreo in Walker Memorial, open to all levels.");
  // One long sentence is cut at a word; words that say nothing leave the copy.
  const long = snippet(`Join us ${"for an evening of games, snacks and new friends ".repeat(4)}in the lounge.`);
  expect(long).toMatch(/^Join us for an evening of games, .*…$/);
  expect(long.length).toBeLessThanOrEqual(160);
  expect(snippet("See you tomorrow! 🎉 #fun")).toBe("Board Game Social at University of Waterloo: MC Comfy Lounge. Dates, times, place, cost and how to attend on Wat2Do.");
  expect(snippet("BRING YOUR OWN MUG", montreal)).toBe("BRING YOUR OWN MUG. Dates, heures, lieu, prix et inscription sur Wat2Do.");
  for (const description of ["📅 WEEK AT A GLANCE | NOV. 30 – DEC. 4 ❤️💙 December is here, Badgers! 🦡 We’ve got a full week of events.", "When: Friday 7pm Where: SLC Great Hall. Tonight only!", "#️⃣ #a #b"]) {
    const text = snippet(description);
    expect(text.length, text).toBeLessThanOrEqual(socialPreviews.description_max_characters);
    expect(text.length, text).toBeGreaterThanOrEqual(socialPreviews.description_min_characters);
    expect(text, text).not.toMatch(/[\p{Extended_Pictographic}#\u2014]|\b(Kind|Title|When|Where|Host|Source URL):|\b(today|tonight|tomorrow)\b/iu);
  }
});

test("a hidden school's pages stay out of search, whatever the page would say", () => {
  const testu = { ...school("testu", "Test University", null), hidden: true };
  expect(read(buildSchoolPageMetadata({ page: "landing", school: "testu", schoolRecord: testu, image, index: true })).index).toBe(false);
  expect(recordSnippet("event", { name: "Board Game Social", details: [] }, testu).index).toBe(false);
  expect(recordSnippet("club", { name: "Board Games Club", details: [] }, testu).index).toBe(false);
  // A live school's pages keep what they say, and a school that cannot be read is no reason to hide one.
  expect(read(buildSchoolPageMetadata({ page: "landing", school: "uwaterloo", schoolRecord: waterloo, image })).index).toBe(true);
  expect(recordSnippet("event", { name: "Board Game Social", details: [] }, waterloo, false).index).toBe(false);
  expect(recordSnippet("event", { name: "Board Game Social", details: [] }, null).index).toBe(true);
});

test("the brand's structured data names Wat2Do, its logo and every school's Instagram account", () => {
  const data = buildBrandStructuredData([{ slug: "uwaterloo" }, { slug: "udem" }]);
  expect(data).toEqual({
    "@context": "https://schema.org",
    "@graph": [
      expect.objectContaining({
        "@type": "Organization",
        "@id": "https://wat2do.io/#organization",
        name: "Wat2Do",
        url: "https://wat2do.io/",
        logo: { "@type": "ImageObject", url: "https://wat2do.io/icon-512.png", width: 512, height: 512 },
        sameAs: [
          "https://www.linkedin.com/company/wat2do/",
          "https://www.instagram.com/wat2do.uwaterloo/",
          "https://www.instagram.com/wat2do.udem/",
        ],
      }),
      expect.objectContaining({
        "@type": "WebSite",
        "@id": "https://wat2do.io/#website",
        name: "Wat2Do",
        url: "https://wat2do.io/",
        publisher: { "@id": "https://wat2do.io/#organization" },
      }),
    ],
  });
});

test("a page without a usable image of its own shares Wat2Do's card", async () => {
  const card = await sharp(new URL("../public/images/brand/wat2do-share.png", import.meta.url).pathname).metadata();
  expect(card).toMatchObject({ format: "png", width: BRAND_SHARE_IMAGE.width, height: BRAND_SHARE_IMAGE.height });
  expect(BRAND_SHARE_IMAGE).toEqual({
    url: "https://wat2do.io/images/brand/wat2do-share.png",
    alt: "Wat2Do",
    width: 1200,
    height: 630,
    type: "image/png",
  });
  expect(selectSeoImage(null, "Poster")).toBe(BRAND_SHARE_IMAGE);
  expect(selectSeoImage("data:image/png;base64,AAAA", "Poster")).toBe(BRAND_SHARE_IMAGE);
  expect(selectSeoImage("https://media.wat2do.io/a.jpg", "Poster")).toEqual({ url: "https://media.wat2do.io/a.jpg", alt: "Poster" });
});

test("a club or event page opens in place on any host that stands for its school, and moves only to another school's site", () => {
  // wat2do.io and www stand for the default school, as the lists they serve do.
  expect(hostServesSchool("wat2do.io", "uwaterloo")).toBe(true);
  expect(hostServesSchool("www.wat2do.io", "uwaterloo")).toBe(true);
  expect(hostServesSchool("uwaterloo.wat2do.io", "uwaterloo")).toBe(true);
  // Another school's page leaves for that school's own site.
  expect(hostServesSchool("wat2do.io", "wlu")).toBe(false);
  expect(hostServesSchool("uwaterloo.wat2do.io", "wlu")).toBe(false);
  expect(hostServesSchool("wlu.wat2do.io", "uwaterloo")).toBe(false);
  // Hosts other than wat2do.io serve every school.
  expect(hostServesSchool("127.0.0.1:3000", "wlu")).toBe(true);
  expect(hostServesSchool(null, "wlu")).toBe(true);
});

test("each list page names its school in its heading and lead, in the school's own language", () => {
  const intro = (page: "events" | "clubs" | "positions", record: School) => buildSchoolListIntro(page, record.slug, record);
  expect(intro("events", waterloo)).toEqual({
    heading: "University of Waterloo events",
    leadBefore: "Club events, free food, parties, workshops and career nights at University of Waterloo, updated ",
    leadAfter: ".",
  });
  expect(intro("clubs", waterloo).heading).toBe("University of Waterloo clubs");
  expect(intro("positions", waterloo).heading).toBe("University of Waterloo club positions");
  // French elides "de" before a vowel: de l'Université de Montréal.
  expect(intro("events", montreal)).toEqual({
    heading: "Événements de l'Université de Montréal",
    leadBefore: "Les événements des clubs de l'Université de Montréal au même endroit : bouffe gratuite, partys, ateliers et réseautage, mis à jour le ",
    leadAfter: ".",
  });
  expect(intro("clubs", montreal).heading).toBe("Clubs de l'Université de Montréal");
  expect(intro("positions", montreal).heading).toBe("Postes dans les clubs de l'Université de Montréal");
  for (const page of ["events", "clubs", "positions"] as const) {
    for (const record of [waterloo, montreal]) {
      const { leadBefore, leadAfter } = intro(page, record);
      expect(leadBefore + leadAfter).toContain(record.name);
      expect(`${leadBefore}${leadAfter}`).not.toContain("{updatedOn}");
    }
  }
  // Before the directory loads, the slug stands in for the name.
  expect(buildSchoolListIntro("events", "uwaterloo", null).heading).toBe("uwaterloo events");
});

test("a list's update date is the school's own calendar day, month and day only", () => {
  // 03:30 UTC on December 10 is still December 9 in Toronto and Vancouver.
  const lateEvening = Date.UTC(2026, 11, 10, 3, 30);
  expect(formatListUpdatedOn(lateEvening, waterloo)).toBe("December 9");
  expect(formatListUpdatedOn(lateEvening, montreal)).toBe("9 décembre");
  expect(formatListUpdatedOn(lateEvening, { ...waterloo, timezone: "Europe/London" })).toBe("December 10");
});
