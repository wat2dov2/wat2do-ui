import { normalizeInstagramHandle } from "@/shared/utils/url";
/**
 * Slide view models for the published carousel image.
 *
 * A carousel slide is a deterministic function of event data: the same event
 * always produces the same slide, in both the admin preview and PNG render route.
 */

import {
  getClubCategoryConfig,
  getClubCategoryDoodleDataUris,
} from "@/shared/data/clubCategoryStyles";
import { getAppConstantsSnapshot } from "@/shared/api/metaApi";
import { getSchoolPublicUrl } from "@/shared/constants/schools";
import { getSchoolColors, type SchoolColors } from "@/shared/lib/schoolBranding";
import { buildInstagramCoverLogo } from "@/shared/lib/instagramCoverLogo";
import { createInstance, type i18n } from "i18next";
import type { School } from "@/shared/api/schools.api";
import type { ApiInstagramPositionPostResponse, ApiInstagramPublishBatchResponse } from "@/shared/generated";
import { formatCardTime } from "@/shared/utils/date";
import { computeEventBadges, translateCategory } from "@/shared/utils/event";
import sharedEnglish from "@/shared/locales/en.json" with { type: "json" };
import eventsEnglish from "@/features/events/locales/en.json" with { type: "json" };
import clubsEnglish from "@/features/clubs/locales/en.json" with { type: "json" };
import { loadLazyLanguage } from "@/shared/lib/languageLoaders";
import instagramPublishing from "../../../../../backend/controlbox/instagram_publishing.json" with { type: "json" };

export const SLIDE_WIDTH = 1080;
export const SLIDE_HEIGHT = 1350;
export const SLIDE_CARD_INSET = 32;
export const SLIDE_EVENT_HEADER_HEIGHT = 132;
export const SLIDE_EVENT_FOOTER_HEIGHT = 130;
/** Raster preparation and template layout use the same physical image bounds. */
export const SLIDE_POSTER_REGIONS = {
  event: { width: SLIDE_WIDTH - 128, height: 960 },
  cover: { width: 280, height: 392 },
  avatar: { width: 88, height: 88 },
  // Downloaded at the largest card's size; smaller cards print it scaled down.
  outro: { width: 224, height: 280 },
} as const;

/** The event header's avatar-to-text gap, and the club's handle or name beside it. */
export const SLIDE_HEADER_GAP = 20;
export const SLIDE_AUTHOR_TEXT = { fontSize: 32, fontWeight: 700 } as const;
/** The website's verified check after a claimed club's name: a little taller than the capitals, as Instagram draws its own. */
export const SLIDE_VERIFIED_CHECK = { size: 30, gap: 8 } as const;

/**
 * How wide the author may print in an event slide's header: the card's inner
 * width (the poster's) less the avatar, its gap, and the check when there is one.
 */
export function eventSlideAuthorWidth(poster: { width: number }, verified: boolean): number {
  const check = verified ? SLIDE_VERIFIED_CHECK.size + SLIDE_VERIFIED_CHECK.gap : 0;
  return poster.width - SLIDE_POSTER_REGIONS.avatar.width - SLIDE_HEADER_GAP - check;
}

/** Event fields a slide reads. Mirrors the backend's stored event snapshot. */
export interface SlideEvent {
  id: number;
  sticker_labels?: string[];
  club_id?: number | null;
  title?: string | null;
  description?: string | null;
  category?: string | null;
  location?: string | null;
  club?: string | null;
  ig_handle?: string | null;
  club_ig?: string | null;
  club_logo_url?: string | null;
  /** Whether the event's club is claimed (`claimed_club!` on the API), as the website's check shows it. */
  verified?: boolean | null;
  school?: string | null;
  source_image_url?: string | null;
  dtstart_utc?: string | null;
  dtend_utc?: string | null;
  /** IANA zone resolved server-side; slides print local times. */
  tz: string;
  price?: number | null;
  food?: string[] | null;
  cancelled?: boolean | null;
  registration?: boolean | null;
}

export const SLIDE_STICKER_SIZE = { width: 208, height: 90 } as const;

export interface EventSlideModel {
  /** Localized event category, also used by the artwork review library. */
  category: { label: string; color: string };
  title: string;
  dateLine: string;
  timeLine: string;
  location: string;
  /** Instagram handle, or the club name when no handle is known. */
  author: string;
  /** The localized "Verified" label when the club is claimed, drawn as the website's blue check after the author; empty when it is not. */
  verifiedLabel: string;
  avatarSrc: string;
  poster: { width: number; height: number };
  /** The school's public domain, also used in the artwork review library. */
  siteName: string;
  colors: SchoolColors;
  doodleIcons: string[];
  stickers: { id: string; label: string; lines: string[]; shape: number; styleSeed: number; left: number; top: number; rotation: number; scale: number }[];
  /** Event facts use the same localized labels as the website's cards. */
  badges: string[];
  imageSrc: string;
}

export interface CoverSlideModel {
  /** The school's brand pair; the whole cover is drawn from these two colours. */
  colors: SchoolColors;
  /** The canonical Wat2Do mark recoloured from the same school pair. */
  logoSrc: string;
  /** Stable category doodles recoloured with the school's secondary color. */
  doodleIcons: string[];
  /** The batch date, for example "Sunday, July 26th". */
  dateLine: string;
  /** Events added to this school in the batch's scrape window. */
  newEventCount: number;
  headline: string;
  body: string;
  /** Footer copy: the swipe prompt, and the school's own origin. */
  swipeLine: string;
  siteLine: string;
  /** Posters of the events on the carousel, fanned along the lower edge. */
  tiles: string[];
}

/** The outro's densest grid: ten miniature event cards, two to a row. */
export const OUTRO_GRID_COLUMNS = 2;
export const OUTRO_GRID_ROWS = 5;
/** Fewer events print larger cards, up to this multiple of the densest card. */
export const OUTRO_CARD_MAX_SCALE = 1.8;
const OUTRO_GRID_CELLS = OUTRO_GRID_COLUMNS * OUTRO_GRID_ROWS;

export interface OutroSlideCard {
  title: string;
  club: string;
  /** "Thu, Oct 22 · 10:00 PM" in the event's own zone, or "Apply by Tue, Jan 5". */
  when: string;
  /** The event's place, or how many more roles a recruiting post has. */
  location: string;
  /** Poster to print; empty shows the card's blank poster well. */
  posterSrc: string;
}

export interface OutroSlideModel {
  colors: SchoolColors;
  logoSrc: string;
  doodleIcons: string[];
  headline: string;
  /** The scrape's other events or recruiting posts, soonest first; an outro has none when the scrape found no more. */
  cards: OutroSlideCard[];
  /** Events or posts without a card; the grid's last cell counts them when non-zero. */
  hiddenCount: number;
  moreLabel: string;
  /** The school's own site, or its positions page, which the slide points to in either case. */
  siteName: string;
  siteLine: string;
}

const slideLocales = new Map<School["language"], Promise<i18n>>();

/** Artwork never changes the reviewing admin's language or another render's locale. */
export function getInstagramSlideLocale(language: School["language"]): Promise<i18n> {
  let locale = slideLocales.get(language);
  if (!locale) {
    locale = (async () => {
      const translation = language === "en"
        ? { ...sharedEnglish, ...eventsEnglish, ...clubsEnglish }
        : await loadLazyLanguage(language);
      const instance = createInstance();
      await instance.init({
        lng: language,
        fallbackLng: false,
        interpolation: { escapeValue: false },
        resources: { [language]: { translation } },
      });
      return instance;
    })().catch(error => {
      slideLocales.delete(language);
      throw error;
    });
    slideLocales.set(language, locale);
  }
  return locale;
}

function text(value: string | null | undefined, fallback = ""): string {
  const cleaned = (value ?? "").replace(/\s+/g, " ").trim();
  return cleaned || fallback;
}

/**
 * Absolute dates survive publication; times share the event card's range formatter.
 *
 * Formatted with an explicit zone so the browser preview and the server render
 * agree regardless of where either one runs.
 */
function formatSlideDate(event: SlideEvent, locale: string): { dateLine: string; timeLine: string } {
  const start = event.dtstart_utc ? new Date(event.dtstart_utc) : null;
  if (!start || Number.isNaN(start.getTime())) {
    return { dateLine: "", timeLine: "" };
  }

  const timeZone = event.tz;
  return {
    dateLine: new Intl.DateTimeFormat(locale, {
      weekday: "long",
      month: "long",
      day: "numeric",
      timeZone,
    }).format(start),
    timeLine: formatCardTime({ occurrences: [{ dtstart_utc: event.dtstart_utc!, dtend_utc: event.dtend_utc }] }, timeZone, locale),
  };
}

/** Semantic styles stay the same across schools, events and label ordering. */
function stickerStyle(label: string): { shape: number; styleSeed: number } {
  const normalized = label.normalize("NFD").replace(/\p{Diacritic}/gu, "").toLowerCase().replace(/[^\p{L}\p{N}$]+/gu, " ").trim();
  const families = [
    { shape: 2, words: /\b(reg|registration|rsvp|inscr|inscription)\b/ },
    { shape: 3, words: /\b(food|pizza|snacks?|meals?|breakfast|lunch|dinner|tea|coffee|drinks?|refreshments|bbq|repas|nourriture|cafe|collations?|boissons?)\b/ },
    { shape: 0, words: /\b(free|gratuit|gratuite)\b|\$|\b(entry|admission|cost|price|paid|tickets?|tarif|prix|entree|billet)\b/ },
    { shape: 1, words: /\b(prizes?|cash|awards?|gifts?|giveaways?|lots?|cadeaux|recompenses)\b/ },
    { shape: 9, words: /\b(meet|friends?|networking|network|people|social|rencontre|reseautage|amis)\b/ },
    { shape: 6, words: /\b(workshop|learn|skills?|training|prep|expert|atelier|formation)\b/ },
    { shape: 7, words: /\b(games?|quiz|trivia|play|jeux|jeu)\b/ },
    { shape: 8, words: /\b(show|music|live|performance|concert|spectacle|musique|dj|mic|micro|karaoke|dancing|danse)\b/ },
    { shape: 5, words: /\b(welcome|open|everyone|bienvenue|tous)\b/ },
  ];
  const family = families.find(({ words }) => words.test(normalized));
  const hash = [...normalized].reduce((value, char) => (Math.imul(value, 31) + char.charCodeAt(0)) >>> 0, 0);
  return { shape: family?.shape ?? hash % instagramPublishing.sticker_shape_count, styleSeed: family?.shape ?? hash };
}

/** Fill the white footer before covering any event artwork. */
function stickerPositions(eventId: number, count: number, poster: { width: number; height: number }) {
  let seed = Math.imul(eventId, 2654435761) >>> 0;
  const random = () => {
    seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const gap = Math.min(24, poster.width / Math.max(1, count * 4));
  // Include the largest rotated footprint and jitter when fitting a narrow mock.
  const radians = 5 * Math.PI / 180;
  const rotatedWidth = SLIDE_STICKER_SIZE.width * Math.cos(radians) + SLIDE_STICKER_SIZE.height * Math.sin(radians);
  const scale = count ? Math.min(1, Math.max(1, poster.width - 16 - (count - 1) * gap) / (count * rotatedWidth)) : 1;
  const stickerWidth = SLIDE_STICKER_SIZE.width * scale;
  const rowWidth = count * stickerWidth + Math.max(0, count - 1) * gap;
  const rowLeft = (SLIDE_WIDTH - rowWidth) / 2;
  const cardHeight = SLIDE_EVENT_HEADER_HEIGHT + poster.height + SLIDE_EVENT_FOOTER_HEIGHT;
  const footerTop = (SLIDE_HEIGHT - cardHeight) / 2 + SLIDE_EVENT_HEADER_HEIGHT + poster.height;
  const positions = Array.from({ length: count }, (_, index) => ({
    left: rowLeft + index * (stickerWidth + gap) - (SLIDE_STICKER_SIZE.width - stickerWidth) / 2 + Math.floor(random() * 9) - 4,
    top: footerTop + (SLIDE_EVENT_FOOTER_HEIGHT - SLIDE_STICKER_SIZE.height) / 2 + Math.floor(random() * 13) - 6,
    rotation: Math.floor(random() * 11) - 5,
    scale,
  }));
  // Label order does not dictate which side gets a practical detail.
  for (let index = positions.length - 1; index > 0; index--) {
    const other = Math.floor(random() * (index + 1));
    [positions[index], positions[other]] = [positions[other], positions[index]];
  }
  return positions;
}

/** Fit the full poster inside the fixed image region, with room for card padding. */
export function fitEventSlidePoster(width: number, height: number) {
  const bounds = SLIDE_POSTER_REGIONS.event;
  const scale = Math.min((bounds.width - SLIDE_CARD_INSET * 2) / width, bounds.height / height);
  return { width: Math.round(width * scale), height: Math.round(height * scale) };
}

export async function buildEventSlideModel(
  event: SlideEvent,
  language: School["language"],
  imageSrc = event.source_image_url ?? "",
  avatarSrc = event.club_logo_url ?? "",
  context?: { school: Pick<School, "name" | "primary_color" | "secondary_color">; poster?: { width: number; height: number } },
): Promise<EventSlideModel> {
  if (!event.tz) throw new Error("School timezone is required for event slides");
  const categoryName = event.category?.trim() ?? "";
  if (!getAppConstantsSnapshot().event_categories.includes(categoryName)) {
    throw new Error(`Event ${event.id} needs a valid category before rendering an Instagram slide`);
  }
  const { t } = await getInstagramSlideLocale(language);
  const { dateLine, timeLine } = formatSlideDate(event, language);
  const category = getClubCategoryConfig(categoryName);
  const siteName = getSchoolPublicUrl(event.school);
  const colors = context ? getSchoolColors(context.school) : { primary: "#FFD54A", secondary: "#171A16" };
  const labels = [...new Set(event.sticker_labels ?? [])].slice(0, instagramPublishing.maximum_stickers_per_event);
  const poster = context?.poster ?? fitEventSlidePoster(4, 5);
  const positions = stickerPositions(event.id, labels.length, poster);
  const stickers = labels.map((label, index) => {
    const lines: string[] = [];
    for (const word of label.split(/\s+/)) {
      const last = lines.at(-1);
      if (last && [...`${last} ${word}`].length <= instagramPublishing.sticker_line_character_limit)
        lines[lines.length - 1] = `${last} ${word}`;
      else lines.push(word);
    }
    if (lines.length > instagramPublishing.sticker_maximum_lines || lines.some(line => [...line].length > instagramPublishing.sticker_line_character_limit))
      throw new Error(`Event ${event.id} has a sticker that exceeds the artwork text bounds`);
    return { id: String(index), label, lines, ...stickerStyle(label), ...positions[index] };
  });
  const handle = normalizeInstagramHandle(event.ig_handle) || normalizeInstagramHandle(event.club_ig);
  return {
    category: { label: translateCategory(categoryName, t), color: category.color },
    title: text(event.title),
    dateLine: text(dateLine),
    timeLine: text(timeLine),
    location: text(event.location),
    author: handle || text(event.club, siteName),
    verifiedLabel: event.verified ? t("events.verified") : "",
    avatarSrc,
    poster,
    siteName,
    colors,
    doodleIcons: getClubCategoryDoodleDataUris(colors.secondary, 42),
    stickers,
    badges: computeEventBadges({ ...event, food: event.food ?? [], cancelled: event.cancelled ?? false, registration: event.registration ?? false }, t).map(badge => badge.text),
    imageSrc,
  };
}

/**
 * The cover, compiled from the batch it belongs to.
 *
 * Everything on it is derived: the school decides the colours and the link, the
 * batch's local date supplies the date line, the scrape window supplies the
 * headline number, and the carousel's events supply the selection count and
 * fanned posters. `body` is the one line an admin writes; left empty it states
 * how many events were picked.
 */
export function buildCoverSlideModel({
  school,
  language,
  colors,
  localDate,
  batchKind = "events",
  newEventCount,
  eventCount,
  body,
  tiles,
}: {
  school: string;
  language: "en" | "fr";
  colors: SchoolColors;
  /** The batch's `local_date`, as `YYYY-MM-DD`. */
  localDate: string;
  batchKind?: ApiInstagramPublishBatchResponse["batch_kind"];
  newEventCount: number;
  /** Number of event IDs in the batch, including events without poster images. */
  eventCount: number;
  body: string;
  tiles: string[];
}): CoverSlideModel {
  return {
    colors,
    logoSrc: buildInstagramCoverLogo(colors),
    doodleIcons: getClubCategoryDoodleDataUris(colors.secondary, 42),
    dateLine: formatCoverDate(localDate, language),
    newEventCount,
    headline: batchKind === "employers_on_campus"
      ? (language === "fr" ? "OCCASIONS DE RÉSEAUTAGE" : "NETWORKING OPPORTUNITIES")
      : newEventCount === 1
        ? (language === "fr" ? "NOUVEL ÉVÉNEMENT À DÉCOUVRIR" : "NEW EVENT TO EXPLORE")
        : (language === "fr" ? "NOUVEAUX ÉVÉNEMENTS À DÉCOUVRIR" : "NEW EVENTS TO EXPLORE"),
    body: text(body, batchKind === "employers_on_campus"
      ? (language === "fr" ? `${eventCount} occasions de réseauter` : `${eventCount} chances to meet people who can help your career`)
      : defaultCoverBody(eventCount, language)),
    swipeLine: newEventCount === 1
      ? (language === "fr" ? "Voir l’événement" : "Swipe to see the event")
      : (language === "fr" ? "Voir les événements" : "Swipe to see the events"),
    siteLine: `${language === "fr" ? "Plus d’infos sur" : "More info on"} ${getSchoolPublicUrl(school)}`,
    tiles: tiles.slice(0, instagramPublishing.maximum_event_slides),
  };
}

/**
 * The events that get a card on the outro, in order.
 *
 * Every event fits when there are no more than the grid holds. Otherwise the
 * last cell is given up to count the rest, so one fewer event is shown.
 */
export function selectOutroEvents<T>(events: T[]): T[] {
  return events.length <= OUTRO_GRID_CELLS ? events : events.slice(0, OUTRO_GRID_CELLS - 1);
}

/**
 * The slide after the event slides, compiled from the scrape's other events.
 *
 * The backend sends every upcoming event from the cover's scrape window that did
 * not get a slide of its own, soonest first. The slide shows them as a grid of
 * miniature cards and counts any that do not fit; with none it simply points to
 * the school's site. `posters` aligns with `selectOutroEvents(events)`; without
 * it each card prints its event's own poster URL, as the browser preview does.
 */
export function buildOutroSlideModel({
  school,
  language,
  colors,
  batchKind = "events",
  events,
  posters,
}: {
  school: string;
  language: "en" | "fr";
  colors: SchoolColors;
  batchKind?: ApiInstagramPublishBatchResponse["batch_kind"];
  events: SlideEvent[];
  posters?: string[];
}): OutroSlideModel {
  const siteName = getSchoolPublicUrl(school);
  const cards = selectOutroEvents(events).map((event, index): OutroSlideCard => {
    const handle = normalizeInstagramHandle(event.ig_handle) || normalizeInstagramHandle(event.club_ig);
    return {
      title: text(event.title),
      club: handle ? `@${handle}` : text(event.club),
      when: formatOutroWhen(event, language),
      location: text(event.location),
      posterSrc: posters ? posters[index] ?? "" : text(event.source_image_url),
    };
  });
  const hiddenCount = events.length - cards.length;
  const employers = batchKind === "employers_on_campus";
  return {
    colors,
    logoSrc: buildInstagramCoverLogo(colors),
    doodleIcons: getClubCategoryDoodleDataUris(colors.secondary, 42),
    headline: cards.length
      ? employers
        ? (language === "fr" ? "AUTRES OCCASIONS DE RÉSEAUTAGE" : "MORE NETWORKING")
        : (language === "fr" ? "PLUS DE NOUVEAUX ÉVÉNEMENTS" : "MORE NEW EVENTS")
      : employers
        ? (language === "fr" ? "DÉCOUVREZ TOUTES LES OCCASIONS" : "CHECK OUT EVERY ONE")
        : (language === "fr" ? "DÉCOUVREZ TOUS LES ÉVÉNEMENTS" : "CHECK OUT EVERY EVENT"),
    cards,
    hiddenCount,
    moreLabel: language === "fr" ? `+${hiddenCount} autres` : `+${hiddenCount} more`,
    siteName,
    siteLine: `${language === "fr" ? "Plus d’infos sur" : "More info on"} ${siteName}`,
  };
}

/**
 * The carousel's last slide when clubs are recruiting: the outro's grid with one
 * card per recruiting post (Tony, 2026-12-24). A post's roles share its poster,
 * so a card per role would print the same poster up to a dozen times.
 *
 * The backend sends the posts in card order, soonest deadline first, and none
 * means no slide. `posters` aligns with `selectOutroEvents(posts)`, as on the outro.
 */
export function buildPositionsSlideModel({
  school,
  language,
  colors,
  posts,
  posters,
}: {
  school: string;
  language: "en" | "fr";
  colors: SchoolColors;
  posts: ApiInstagramPositionPostResponse[];
  posters?: string[];
}): OutroSlideModel {
  const siteName = `${getSchoolPublicUrl(school)}/positions`;
  const shownPosts = selectOutroEvents(posts);
  const cards = shownPosts.map((post, index): OutroSlideCard => {
    const roles = rolesThatFit(post.roles);
    return {
      club: positionPostClub(post),
      title: roles.join(", "),
      when: formatApplyBy(post.deadline, language),
      location: formatMoreRoles(post.roles.length - roles.length, language),
      posterSrc: posters ? posters[index] ?? "" : text(post.source_image_url),
    };
  });
  // A club can have two recruiting posts in one window, so its name counts once.
  const hiddenClubs = new Set(posts.slice(shownPosts.length).map(positionPostClub)).size;
  return {
    colors,
    logoSrc: buildInstagramCoverLogo(colors),
    doodleIcons: getClubCategoryDoodleDataUris(colors.secondary, 42),
    headline: language === "fr" ? "NOUVEAUX POSTES DANS LES CLUBS" : "NEW CLUB POSITIONS",
    cards,
    hiddenCount: posts.length - cards.length,
    moreLabel: `+${hiddenClubs} ${hiddenClubs === 1 ? "club" : "clubs"}`,
    siteName,
    siteLine: `${language === "fr" ? "Voir tous les postes sur" : "See all positions on"} ${siteName}`,
  };
}

function positionPostClub(post: ApiInstagramPositionPostResponse): string {
  const handle = normalizeInstagramHandle(post.ig_handle);
  return handle ? `@${handle}` : text(post.club);
}

/** About as many characters of role names as two title lines of the smallest card hold, so a role after the first is rarely cut short. */
const ROLE_LIST_CHARACTERS = 30;

/** The first roles of a post that fit its card, always at least one. */
function rolesThatFit(roles: string[]): string[] {
  const names = roles.map(role => text(role));
  let count = 1;
  while (count < names.length && names.slice(0, count + 1).join(", ").length <= ROLE_LIST_CHARACTERS) count += 1;
  return names.slice(0, count);
}

/** "+3 more roles", or nothing when the card names them all. */
function formatMoreRoles(count: number, language: "en" | "fr"): string {
  if (count <= 0) return "";
  if (language === "fr") return `+${count} ${count === 1 ? "autre poste" : "autres postes"}`;
  return `+${count} more ${count === 1 ? "role" : "roles"}`;
}

/** "Apply by Tue, Jan 5", from a calendar date with no time zone. */
function formatApplyBy(deadline: string | null | undefined, language: "en" | "fr"): string {
  const day = deadline ? new Date(`${deadline}T00:00:00Z`) : null;
  if (!day || Number.isNaN(day.getTime())) return "";
  const date = new Intl.DateTimeFormat(language, { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" }).format(day);
  return language === "fr" ? `Avant le ${date}` : `Apply by ${date}`;
}

/** "Thu, Oct 22 · 10:00 PM": the start only, in the event's own zone. */
function formatOutroWhen(event: SlideEvent, locale: string): string {
  const start = event.dtstart_utc ? new Date(event.dtstart_utc) : null;
  if (!start || Number.isNaN(start.getTime())) return "";
  const format = (options: Intl.DateTimeFormatOptions) =>
    new Intl.DateTimeFormat(locale, { ...options, timeZone: event.tz }).format(start).replace(/[\u2009\u202f]/g, " ");
  return `${format({ weekday: "short", month: "short", day: "numeric" })} · ${format({ hour: "numeric", minute: "2-digit" })}`;
}

export function defaultCoverBody(eventCount: number, language: "en" | "fr"): string {
  if (eventCount === 1) return language === "fr" ? "Un événement sur le campus à découvrir" : "Here is one you should know about";
  return language === "fr" ? `${eventCount} événements sur le campus à découvrir` : `Here are the ${eventCount} you should know about`;
}

/**
 * "Sunday, July 26th" from a `YYYY-MM-DD` local date.
 *
 * Formatted in UTC because the date is already local to the school: parsing it
 * gives UTC midnight, and any other zone would slide it a day.
 */
function formatCoverDate(localDate: string, language: "en" | "fr"): string {
  const parsed = new Date(`${localDate}T00:00:00Z`);
  if (Number.isNaN(parsed.getTime())) return "";
  if (language === "fr") return new Intl.DateTimeFormat("fr-CA", { weekday: "long", month: "long", day: "numeric", timeZone: "UTC" }).format(parsed);

  const parts = new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).formatToParts(parsed);
  const weekday = parts.find(({ type }) => type === "weekday")?.value ?? "";
  const month = parts.find(({ type }) => type === "month")?.value ?? "";
  const day = parsed.getUTCDate();
  const suffix =
    day % 100 >= 11 && day % 100 <= 13
      ? "th"
      : (["th", "st", "nd", "rd"][day % 10] ?? "th");

  return `${weekday}, ${month} ${day}${suffix}`;
}
