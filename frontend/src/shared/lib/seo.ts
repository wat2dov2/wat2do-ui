import type { Metadata } from "next";

import type { School, SchoolSummary } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import { EXTERNAL_LINKS, schoolInstagramUrl } from "@/shared/constants/links";
import { ROUTES } from "@/shared/constants/routes";
import { getSchoolFromRequestHost, getSchoolPublicUrl, resolveSchool } from "@/shared/constants/schools";

const SITE_NAME = "Wat2Do";
const PRODUCTION_ORIGIN = "https://wat2do.io";

type SeoLanguage = School["language"];

const OPEN_GRAPH_LOCALES: Record<SeoLanguage, string> = {
  en: "en_US",
  fr: "fr_CA",
};

export interface SeoImage {
  url: string;
  alt: string;
  width?: number;
  height?: number;
  type?: string;
}

/**
 * Wat2Do's wordmark card (frontend/public/images/brand/wat2do-share.png): the
 * preview of brand pages, and of any page without an image of its own.
 */
export const BRAND_SHARE_IMAGE: SeoImage = {
  url: `${PRODUCTION_ORIGIN}/images/brand/wat2do-share.png`,
  alt: SITE_NAME,
  width: 1200,
  height: 630,
  type: "image/png",
};

/** What Wat2Do is, for pages without a description of their own and the brand's structured data. */
export const BRAND_DESCRIPTION =
  "Club events, free food, parties, workshops and open club roles at universities across Canada and the US, all in one place and updated daily.";

interface PublicPageMetadataOptions {
  title: string;
  description: string;
  canonicalUrl: string;
  image?: SeoImage;
  index?: boolean;
  language?: SeoLanguage;
}

interface NoIndexMetadataOptions {
  title: string;
  description: string;
  image?: SeoImage;
}

function normalizePath(pathname: string): string {
  if (!pathname || pathname === "/") return "/";
  return `/${pathname.replace(/^\/+|\/+$/g, "")}`;
}

export function getSchoolCanonicalUrl(school: string, pathname: string): string {
  const host = getSchoolPublicUrl(resolveSchool(school));
  return `https://${host}${normalizePath(pathname)}`;
}

export function getBrandCanonicalUrl(pathname: string): string {
  return `${PRODUCTION_ORIGIN}${normalizePath(pathname)}`;
}

/**
 * Whether this host serves a page of `school`'s, or sends the visitor to the
 * school's own site. A school's pages open on its own subdomain and on every
 * host that stands for it: wat2do.io and www stand for the default school,
 * whose lists they serve, so its club and event pages open there in place.
 * Sending them on cost a whole page load after the page had already streamed
 * its skeleton (skeleton, blank, skeleton). Their canonical link still names
 * the school's own site. Hosts other than wat2do.io serve every school.
 */
export function hostServesSchool(
  requestHost: string | null | undefined,
  school: string,
): boolean {
  const hostname = (requestHost ?? "").split(":")[0]?.toLowerCase();
  if (!hostname || !hostname.endsWith("wat2do.io")) return true;
  return getSchoolFromRequestHost(hostname) === resolveSchool(school);
}

/** The entity's own image when it is a web URL, else Wat2Do's card. */
export function selectSeoImage(
  candidateUrl: string | null | undefined,
  candidateAlt: string,
): SeoImage {
  if (!candidateUrl) return BRAND_SHARE_IMAGE;

  try {
    const url = new URL(candidateUrl);
    if (url.protocol !== "http:" && url.protocol !== "https:") return BRAND_SHARE_IMAGE;
    return { url: url.toString(), alt: candidateAlt };
  } catch {
    return BRAND_SHARE_IMAGE;
  }
}

export function buildPublicPageMetadata({
  title,
  description,
  canonicalUrl,
  image = BRAND_SHARE_IMAGE,
  index = true,
  language = "en",
}: PublicPageMetadataOptions): Metadata {
  return {
    title: { absolute: title },
    description,
    alternates: { canonical: canonicalUrl },
    robots: {
      index,
      follow: true,
      googleBot: {
        index,
        follow: true,
        "max-image-preview": "large",
        "max-snippet": -1,
        "max-video-preview": -1,
      },
    },
    openGraph: {
      type: "website",
      title,
      description,
      url: canonicalUrl,
      siteName: SITE_NAME,
      locale: OPEN_GRAPH_LOCALES[language],
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

export function buildNoIndexPageMetadata({
  title,
  description,
  image = BRAND_SHARE_IMAGE,
}: NoIndexMetadataOptions): Metadata {
  return {
    title: { absolute: title },
    description,
    robots: {
      index: false,
      follow: true,
      googleBot: {
        index: false,
        follow: true,
        "max-image-preview": "large",
      },
    },
    openGraph: {
      type: "website",
      title,
      description,
      siteName: SITE_NAME,
      locale: OPEN_GRAPH_LOCALES.en,
      images: [image],
    },
    twitter: {
      card: "summary_large_image",
      title,
      description,
      images: [image],
    },
  };
}

/** The pages every school's site has, each with its own title and description. */
export type SchoolPage = "events" | "clubs" | "positions" | "landing";

const SCHOOL_PAGE_PATHS: Record<SchoolPage, string> = {
  events: ROUTES.EVENTS,
  clubs: ROUTES.CLUBS,
  positions: ROUTES.POSITIONS,
  landing: ROUTES.LANDING,
};

/** A page's titles and descriptions, each list from its fullest form to its shortest. */
interface SchoolPageCopy {
  titles: string[];
  descriptions: string[];
}

type SchoolPageCopyBook = (
  schoolName: string,
  city: string | null,
) => Record<SchoolPage, SchoolPageCopy>;

// French drops "de"/"à" + "la"/"le" to "de l'"/"à l'" before a vowel: "de l'Université Laval".
const FRENCH_ELIDING_NAME = /^[aeiouàâéèêëîïôûüœ]/i;
const frenchOf = (name: string) => `${FRENCH_ELIDING_NAME.test(name) ? "de l'" : "de "}${name}`;
const frenchAt = (name: string) => `${FRENCH_ELIDING_NAME.test(name) ? "à l'" : "à "}${name}`;

/**
 * What each school page says in search results and shared links, in the
 * school's language: what a student finds there, in concrete nouns, and never
 * a live count that could read 0. docs/seo_playbook.md has the rules.
 */
const SCHOOL_PAGE_COPY: Record<SeoLanguage, SchoolPageCopyBook> = {
  en: (name, city) => ({
    events: {
      titles: [
        `${name} Networking and Social Opportunities`,
        `${name} Networking & Social Opportunities`,
        `${name} Networking & Social Events`,
        `${name} Events | Wat2Do`,
      ],
      descriptions: [
        ...(city
          ? [`${name} club events in one place: free food, parties, workshops, career nights and more things to do around ${city}. Updated daily.`]
          : []),
        `${name} club events in one place: free food, parties, workshops, career nights and more things to do on campus. Updated daily.`,
        `${name} club events in one place: free food, parties, workshops and career nights. Updated daily.`,
      ],
    },
    clubs: {
      titles: [
        `${name} Clubs & Student Groups | Wat2Do`,
        `${name} Clubs | Wat2Do`,
      ],
      descriptions: [
        `${name} clubs in one place: what each club does, its upcoming events, open exec roles and where to follow it. Updated daily.`,
        `${name} clubs in one place: what each club does, its events, open roles and where to follow it. Updated daily.`,
      ],
    },
    positions: {
      titles: [
        `${name} Club Positions & Exec Roles | Wat2Do`,
        `${name} Club Positions | Wat2Do`,
        `${name} Club Roles | Wat2Do`,
      ],
      descriptions: [
        `Open club roles at ${name} in one place: exec, committee and volunteer spots, paid positions and internships. Updated daily.`,
        `Open club roles at ${name}: exec, committee and volunteer spots, paid positions and internships. Updated daily.`,
      ],
    },
    landing: {
      titles: [
        `Every ${name} Event in One Place | Wat2Do`,
        `Every ${name} Event | Wat2Do`,
      ],
      descriptions: [
        `Club events at ${name} get buried across hundreds of Instagram accounts. Wat2Do puts them all in one place, minutes after clubs post.`,
        `${name} club events get buried across hundreds of Instagram accounts. Wat2Do puts them in one place, minutes after clubs post.`,
      ],
    },
  }),
  fr: (name) => ({
    events: {
      titles: [
        `Événements et activités ${frenchAt(name)} | Wat2Do`,
        `Événements ${frenchAt(name)} | Wat2Do`,
        `Événements ${frenchAt(name)}`,
      ],
      descriptions: [
        `Les événements des clubs ${frenchOf(name)} au même endroit : bouffe gratuite, partys, ateliers, soirées réseautage et plus. Mis à jour chaque jour.`,
        `Les événements des clubs ${frenchOf(name)} au même endroit : bouffe gratuite, partys, ateliers et réseautage. Mis à jour chaque jour.`,
      ],
    },
    clubs: {
      titles: [
        `Clubs et associations ${frenchOf(name)} | Wat2Do`,
        `Clubs ${frenchOf(name)} | Wat2Do`,
      ],
      descriptions: [
        `Les clubs ${frenchOf(name)} au même endroit : ce que fait chaque club, ses prochains événements, ses postes ouverts et où le suivre. Mis à jour chaque jour.`,
        `Les clubs ${frenchOf(name)} au même endroit : ce que fait chaque club, ses événements, ses postes et où le suivre. Mis à jour chaque jour.`,
      ],
    },
    positions: {
      titles: [
        `Postes dans les clubs ${frenchOf(name)} | Wat2Do`,
        `Postes en club ${frenchAt(name)} | Wat2Do`,
        `Postes en club ${frenchAt(name)}`,
      ],
      descriptions: [
        `Les postes ouverts dans les clubs ${frenchOf(name)} au même endroit : exécutif, comités, bénévolat, postes rémunérés et stages. Mis à jour chaque jour.`,
        `Les postes ouverts dans les clubs ${frenchOf(name)} : exécutif, comités, bénévolat, postes rémunérés et stages. Mis à jour chaque jour.`,
      ],
    },
    landing: {
      titles: [
        `Tous les événements ${frenchOf(name)} | Wat2Do`,
        `Tous les événements ${frenchOf(name)}`,
      ],
      descriptions: [
        `Les événements des clubs ${frenchOf(name)} se perdent dans des centaines de comptes Instagram. Wat2Do les réunit au même endroit, dès leur publication.`,
        `Les événements ${frenchOf(name)} se perdent dans des centaines de comptes Instagram. Wat2Do les réunit au même endroit, dès leur publication.`,
        `Les événements ${frenchOf(name)} se perdent dans des centaines de comptes Instagram. Wat2Do les réunit au même endroit.`,
      ],
    },
  }),
};

/** The list pages, whose intro names the school in one H1 and sums the list up in one lead sentence. */
export type SchoolListPage = Extract<SchoolPage, "events" | "clubs" | "positions">;

/** Where a lead sentence says when its list was last updated. */
const UPDATED_ON = "{updatedOn}";

type SchoolListIntroCopyBook = (schoolName: string) => Record<SchoolListPage, { heading: string; lead: string }>;

/**
 * Each list page's H1 and lead sentence, in the school's language like its
 * title, so the first words a crawler or AI reader meets after the H1 say what
 * the page holds, where, and as of when. The lead names no count: the count
 * line under it follows the reader's filters.
 */
const SCHOOL_LIST_INTRO_COPY: Record<SeoLanguage, SchoolListIntroCopyBook> = {
  en: (name) => ({
    events: {
      heading: `${name} events`,
      lead: `Club events, free food, parties, workshops and career nights at ${name}, updated ${UPDATED_ON}.`,
    },
    clubs: {
      heading: `${name} clubs`,
      lead: `Every club at ${name}, with its upcoming events, open roles and Instagram account, updated ${UPDATED_ON}.`,
    },
    positions: {
      heading: `${name} club positions`,
      lead: `Open exec, committee and volunteer roles in clubs at ${name}, updated ${UPDATED_ON}.`,
    },
  }),
  fr: (name) => ({
    events: {
      heading: `Événements ${frenchOf(name)}`,
      lead: `Les événements des clubs ${frenchOf(name)} au même endroit : bouffe gratuite, partys, ateliers et réseautage, mis à jour le ${UPDATED_ON}.`,
    },
    clubs: {
      heading: `Clubs ${frenchOf(name)}`,
      lead: `Tous les clubs ${frenchOf(name)}, avec leurs événements, leurs postes ouverts et leur compte Instagram, mis à jour le ${UPDATED_ON}.`,
    },
    positions: {
      heading: `Postes dans les clubs ${frenchOf(name)}`,
      lead: `Les postes ouverts dans les clubs ${frenchOf(name)} : exécutif, comités et bénévolat, mis à jour le ${UPDATED_ON}.`,
    },
  }),
};

/** A list page's intro: its H1, and its lead sentence split around the day the list was updated. */
export interface SchoolListIntro {
  heading: string;
  leadBefore: string;
  leadAfter: string;
}

/** `page`'s intro on `school`'s site, in the school's language (its slug stands in for a name the directory cannot give). */
export function buildSchoolListIntro(
  page: SchoolListPage,
  school: string,
  schoolRecord: Pick<SchoolSummary, "name" | "language"> | null,
): SchoolListIntro {
  const { heading, lead } = SCHOOL_LIST_INTRO_COPY[schoolRecord?.language ?? "en"](schoolRecord?.name ?? school)[page];
  const [leadBefore = "", leadAfter = ""] = lead.split(UPDATED_ON);
  return { heading, leadBefore, leadAfter };
}

/**
 * The day a list was updated, as its lead sentence says it ("December 9", "9
 * décembre"): a full month name, since an abbreviated French one ends in a
 * period that would close the sentence twice.
 */
export function formatListUpdatedOn(
  updatedAtMs: number,
  schoolRecord: Pick<SchoolSummary, "language" | "timezone"> | null,
): string {
  return new Intl.DateTimeFormat(schoolRecord?.language === "fr" ? "fr-CA" : "en-CA", {
    month: "long",
    day: "numeric",
    timeZone: schoolRecord?.timezone ?? "UTC",
  }).format(updatedAtMs);
}

/**
 * The fullest candidate within `maxCharacters`, else the shortest one cut at
 * its last word that fits, with an ellipsis: an event or club's own name can
 * run past any limit.
 */
function firstThatFits(candidates: readonly string[], maxCharacters: number): string {
  const fitting = candidates.find((candidate) => candidate.length <= maxCharacters);
  if (fitting) return fitting;
  const cut = candidates[candidates.length - 1].slice(0, maxCharacters - 1);
  const lastSpace = cut.lastIndexOf(" ");
  const words = lastSpace > maxCharacters / 2 ? cut.slice(0, lastSpace) : cut;
  return `${words.replace(/[\s,.;:!?-]+$/u, "")}…`;
}

/** Search keeps a page of a hidden school (the agent tests' testu) out, whatever the page itself would say. */
function indexOnSchoolSite(schoolRecord: Pick<School, "hidden"> | null, index = true): boolean {
  return index && !schoolRecord?.hidden;
}

interface SchoolPageMetadataOptions {
  page: SchoolPage;
  /** The requesting host's school. */
  school: string;
  /** Its record, or null when the school directory cannot be read. */
  schoolRecord: School | null;
  image: SeoImage;
  index?: boolean;
}

/** A school page's metadata, in the school's language, on the school's own host. */
export function buildSchoolPageMetadata({
  page,
  school,
  schoolRecord,
  image,
  index,
}: SchoolPageMetadataOptions): Metadata {
  const language = schoolRecord?.language ?? "en";
  const copy = SCHOOL_PAGE_COPY[language](
    schoolRecord?.name ?? school,
    schoolRecord?.city ?? null,
  )[page];
  const { titleMaxCharacters, descriptionMaxCharacters } = controlBox.socialPreviews;

  return buildPublicPageMetadata({
    title: firstThatFits(copy.titles, titleMaxCharacters),
    description: firstThatFits(copy.descriptions, descriptionMaxCharacters),
    canonicalUrl: getSchoolCanonicalUrl(school, SCHOOL_PAGE_PATHS[page]),
    image,
    index: indexOnSchoolSite(schoolRecord, index),
    language,
  });
}

/** An event's own page or a club's, titled by its name on its school's site. */
export type RecordPage = "event" | "club";

/** What a record page's copy is made of. */
export interface RecordFacts {
  /** The event's title or the club's name. */
  name: string;
  /** An event's place and host club; a club's categories. */
  details: string[];
  /** The record's own words (an event's description), which go ahead of the copy's description. */
  description?: string | null;
}

type RecordPageCopyBook = Record<
  RecordPage,
  (record: Pick<RecordFacts, "name" | "details">, schoolName: string) => SchoolPageCopy
>;

const EVENT_FACTS: Record<SeoLanguage, string> = {
  en: "Dates, times, place, cost and how to attend on Wat2Do.",
  fr: "Dates, heures, lieu, prix et inscription sur Wat2Do.",
};
const CLUB_OFFER_EN = "its upcoming events, open exec roles and where to follow it. Updated daily.";
const CLUB_OFFER_FR = "ses prochains événements, ses postes ouverts et où le suivre. Mis à jour chaque jour.";

/**
 * What an event's or a club's page says in search results and shared links,
 * in its school's language, fullest form first. A club's categories are
 * English labels, so French copy leaves them out.
 */
const RECORD_PAGE_COPY: Record<SeoLanguage, RecordPageCopyBook> = {
  en: {
    event: ({ name, details }, school) => ({
      titles: [`${name} at ${school} | Wat2Do`, `${name} | Wat2Do`, name],
      descriptions: [
        ...(details.length > 0 ? [`${name} at ${school}: ${details.join(", ")}. ${EVENT_FACTS.en}`] : []),
        `${name} at ${school}. ${EVENT_FACTS.en}`,
        `${name}. ${EVENT_FACTS.en}`,
      ],
    }),
    club: ({ name, details }, school) => ({
      titles: [
        `${name} Events and Positions at ${school} | Wat2Do`,
        `${name} at ${school} | Wat2Do`,
        `${name} | Wat2Do`,
        name,
      ],
      descriptions: [
        ...(details.length > 0 ? [`${name} at ${school}, a student club in ${details.join(" and ")}: ${CLUB_OFFER_EN}`] : []),
        `${name} at ${school}: ${CLUB_OFFER_EN}`,
        `${name}: ${CLUB_OFFER_EN}`,
      ],
    }),
  },
  fr: {
    event: ({ name, details }, school) => ({
      titles: [`${name} ${frenchAt(school)} | Wat2Do`, `${name} | Wat2Do`, name],
      descriptions: [
        ...(details.length > 0 ? [`${name} ${frenchAt(school)} : ${details.join(", ")}. ${EVENT_FACTS.fr}`] : []),
        `${name} ${frenchAt(school)}. ${EVENT_FACTS.fr}`,
        `${name}. ${EVENT_FACTS.fr}`,
      ],
    }),
    club: ({ name }, school) => ({
      titles: [
        `${name} : événements et postes ${frenchAt(school)} | Wat2Do`,
        `${name} ${frenchAt(school)} | Wat2Do`,
        `${name} | Wat2Do`,
        name,
      ],
      descriptions: [
        `${name} ${frenchAt(school)} : ${CLUB_OFFER_FR}`,
        `${name} : ${CLUB_OFFER_FR}`,
      ],
    }),
  },
};

/** Pictographs, flags, the skin tones, joiners, variation selectors, keycaps and tags that build them, and decorative glyphs. */
const DECORATION = /\p{Extended_Pictographic}|\p{Regional_Indicator}|\p{Emoji_Modifier}|\u200d|\ufe0e|\ufe0f|\u20e3|[\u{e0020}-\u{e007f}]|[✦✧✮☆❮❯˚]/gu;

/** Text as a search result shows it: no emoji or decorative glyphs, a plain dash for an em dash, one space between words. */
function plainText(text: string): string {
  return text.replace(DECORATION, " ").replace(/\u2014/g, "-").replace(/\s+/g, " ").trim();
}

/** What a record's page calls it when its name is only decoration (a club named "🐟"). */
const UNNAMED_RECORD: Record<SeoLanguage, Record<RecordPage, string>> = {
  en: { event: "Event", club: "Club" },
  fr: { event: "Événement", club: "Club" },
};
/** The word an "@" stands for inside a name ("Ukraine@MIT"). */
const AT_WORD: Record<SeoLanguage, string> = { en: "at", fr: "à" };

/**
 * A record's name as a search result shows it: plain text with no hashtag or
 * handle sign, an "@" inside it read as "at", and a plain word for a name
 * that is only decoration.
 */
function cleanRecordName(name: string, page: RecordPage, language: SeoLanguage): string {
  const cleaned = plainText(
    name
      .replace(/(^|\s)[#@]+(?=\S)/gu, "$1")
      .replace(/\s*@\s*/gu, ` ${AT_WORD[language]} `)
      .replace(/#/g, ""),
  ).replace(/^[\s,.;:!?|-]+|[\s,;:|-]+$/gu, "");
  return /\p{L}|\p{N}/u.test(cleaned) ? cleaned : UNNAMED_RECORD[language][page];
}

/** The listing block a directory agent wrote ahead of an event's own summary ("Kind: event Title: ... Description: "). */
const LISTING_BLOCK = /^\s*Kind:[\s\S]*?\bDescription:\s*/u;
/** A caption's own labels ("Where: SLC"), which read as an import's in a search result. */
const LISTING_LABELS = /\b(?:Kind|Title|When|Where|Host|Source URL):\s*/gu;
/** Words that go stale in a cached snippet: the day they mean moves on. */
const RELATIVE_DAY = /\b(today|tonight|tomorrow|aujourd'hui|ce soir|demain)\b/iu;

/**
 * The space between sentences: after a closing mark, though not after a short
 * abbreviation such as "Dec." or "U.S.", and before a capital or a number.
 */
const SENTENCE_BREAK = /(?<=[.!?]["')\]]*)(?<!\b\p{Lu}[\p{L}.]{0,3}\.)\s+(?=["'“‘([]?[\p{Lu}\p{N}])/u;

/**
 * A record's own words as sentences of plain text, without hashtags, the
 * listing block or its labels, and without a sentence that names a relative
 * day, which a cached page would carry past that day.
 */
function ownSentences(text: string): string[] {
  const plain = plainText(
    text
      .replace(LISTING_BLOCK, "")
      .replace(LISTING_LABELS, "")
      .replace(/(^|\s)#[\p{L}\p{N}_]+/gu, "$1")
      .replace(/#/g, "")
      .replace(/(^|\s)@(?=[\p{L}\p{N}_])/gu, "$1"),
  );
  return plain
    .split(SENTENCE_BREAK)
    .filter((sentence) => /\p{L}/u.test(sentence) && !RELATIVE_DAY.test(sentence));
}

/**
 * The opening `sentences` that fit a search result: whole sentences up to
 * `maxCharacters`, unless they come to under `minCharacters` with more left,
 * which is then cut at a word.
 */
function snippetOf(sentences: string[], minCharacters: number, maxCharacters: number): string {
  let snippet = "";
  for (const sentence of sentences) {
    const longer = snippet ? `${snippet} ${sentence}` : sentence;
    if (longer.length > maxCharacters) {
      return snippet.length >= minCharacters ? snippet : firstThatFits([longer], maxCharacters);
    }
    snippet = longer;
  }
  return snippet;
}

/** What a record page's title and description say, in its school's language and within the limits. */
export interface RecordPageCopy {
  title: string;
  description: string;
  /** The record's own words in full, as plain text, for its structured data; else the description. */
  summary: string;
}

/**
 * `page`'s title and description for `record` on `school`'s site, in the
 * school's language (its slug stands in for a name the directory cannot
 * give). The record's own words, when it has any, open its description: a
 * snippet too short to say much is followed by what the page holds.
 */
export function buildRecordPageCopy(
  page: RecordPage,
  record: RecordFacts,
  school: string,
  schoolRecord: Pick<School, "name" | "language"> | null,
): RecordPageCopy {
  const language = schoolRecord?.language ?? "en";
  const copy = RECORD_PAGE_COPY[language][page](
    { name: cleanRecordName(record.name, page, language), details: record.details },
    schoolRecord?.name ?? school,
  );
  const { titleMaxCharacters, descriptionMinCharacters, descriptionMaxCharacters } = controlBox.socialPreviews;
  const sentences = record.description ? ownSentences(record.description) : [];
  const own = snippetOf(sentences, descriptionMinCharacters, descriptionMaxCharacters);
  const ownWithFacts = own.length >= descriptionMinCharacters ? own : `${own.replace(/[^.!?…]$/u, "$&.")} ${EVENT_FACTS[language]}`;
  const description = firstThatFits(
    own && ownWithFacts.length >= descriptionMinCharacters ? [ownWithFacts, ...copy.descriptions] : copy.descriptions,
    descriptionMaxCharacters,
  );
  return {
    title: firstThatFits(copy.titles, titleMaxCharacters),
    description,
    summary: sentences.join(" ") || description,
  };
}

interface RecordPageMetadataOptions {
  page: RecordPage;
  record: RecordFacts;
  /** The record's school. */
  school: string;
  /** Its record, or null when the school cannot be read. */
  schoolRecord: School | null;
  path: string;
  image: SeoImage;
  index: boolean;
}

/** An event's or a club's page metadata, in its school's language, on its school's own host. */
export function buildRecordPageMetadata({
  page,
  record,
  school,
  schoolRecord,
  path,
  image,
  index,
}: RecordPageMetadataOptions): Metadata {
  const { title, description } = buildRecordPageCopy(page, record, school, schoolRecord);
  return buildPublicPageMetadata({
    title,
    description,
    canonicalUrl: getSchoolCanonicalUrl(school, path),
    image,
    index: indexOnSchoolSite(schoolRecord, index),
    language: schoolRecord?.language ?? "en",
  });
}

/**
 * Wat2Do itself and its website, for the home page (the events feed the root
 * opens) and the about page. Every school's Wat2Do Instagram account is one of
 * the brand's profiles.
 */
export function buildBrandStructuredData(
  schools: readonly Pick<SchoolSummary, "slug">[],
): Record<string, unknown> {
  const organizationId = `${PRODUCTION_ORIGIN}/#organization`;
  return {
    "@context": "https://schema.org",
    "@graph": [
      {
        "@type": "Organization",
        "@id": organizationId,
        name: SITE_NAME,
        url: `${PRODUCTION_ORIGIN}/`,
        description: BRAND_DESCRIPTION,
        logo: {
          "@type": "ImageObject",
          url: `${PRODUCTION_ORIGIN}/icon-512.png`,
          width: 512,
          height: 512,
        },
        sameAs: [
          EXTERNAL_LINKS.LINKEDIN,
          ...schools.map((school) => schoolInstagramUrl(school.slug)),
        ],
      },
      {
        "@type": "WebSite",
        "@id": `${PRODUCTION_ORIGIN}/#website`,
        name: SITE_NAME,
        url: `${PRODUCTION_ORIGIN}/`,
        description: BRAND_DESCRIPTION,
        publisher: { "@id": organizationId },
      },
    ],
  };
}
