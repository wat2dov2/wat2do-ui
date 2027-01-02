import { randomUUID } from "node:crypto";
import { expect, type Locator, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import sharp from "sharp";
import { mockApi } from "./api-fixture";
import siteMessageChallenge from "./site-message-challenge.json" with { type: "json" };
import { PREVIEW_EMAIL_HASH } from "../src/features/auth/lib/previewAccount";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";

/*
 * One campus's API, as the browser specs see it, served through Next's test
 * mode (`mockApi`) to the server's fetches and the browser's alike.
 *
 * Fixtures follow what a campus usually shows: three-digit counts, event
 * titles that wrap to two lines on a card, club names with a handle, short
 * position titles, and clubs with a full screen of events.
 */

export const VIEWPORTS = {
  mobile: { width: 390, height: 844 },
  desktop: { width: 1440, height: 900 },
} as const;

const SCHOOL = {
  slug: "uwaterloo", timezone: "America/Toronto", name: "University of Waterloo", primary_color: "#6b238e",
  secondary_color: "#ffd54f", email_domains: ["uwaterloo.ca"], language: "en", faculties: ["Engineering"],
  // A season on the calendar today, so its chip must already be in the server's and the loading filter row.
  event_seasons: [{
    id: "reading-week", classification_id: "reading_week", labels: { en: "Reading week" },
    display_windows: [{ start_date: new Date(Date.now() - 7 * 86_400_000).toISOString().slice(0, 10), end_date: new Date(Date.now() + 7 * 86_400_000).toISOString().slice(0, 10) }],
  }],
};
// The backend's categories, which the app also ships as its first-paint fallback.
const CATEGORIES = [
  "Arts & Culture", "Academics & Science", "Business", "Community Service", "Environment",
  "Games & Recreation", "Health", "Media & Web", "Politics & Advocacy", "Religion & Spirituality",
];
const EVENT_CATEGORIES = CATEGORIES;
const CLUB_CATEGORIES = CATEGORIES;
const MEDIA = "https://media.skeleton.test";

const EVENT_TITLES = [
  "Fall Formal Ticket Sales and Info Night",
  "Intro to Machine Learning Workshop",
  "Diwali Night Cultural Showcase 2026",
  "Resume Review with Industry Mentors",
  "Board Game Social and Pizza Night",
  "Women in Engineering Networking Mixer",
  "Hack the North Info Session",
  "Midterm Study Session: Calculus 1",
  "Salsa Dance Lessons for Beginners",
  "Varsity Volleyball Home Opener",
  "Open Mic Night at the Bombshelter",
  "Startup Pitch Practice Evening",
  "Mental Health Awareness Week Kickoff",
  "Photography Walk Around Campus",
  "Chess Club Weekly Blitz Tournament",
  "Bubble Tea Social with the Korean Students Association",
];
const LOCATIONS = ["SLC Great Hall", "E7 4053", "MC Comfy Lounge", "DC 1350", "PAC Gym 2", "STC 0050"];
const CLUB_NAMES = [
  "Waterloo Engineering Society", "UW Computer Science Club", "Korean Students Association",
  "Dance Club", "Chess Club", "Photography Club", "UW Robotics Team", "Bubble Tea Appreciation Society",
  "Women in Computer Science", "Debate Society", "Outdoors Club", "Film Society",
  "Investment Club", "Formula Electric", "Climbing Club", "Anime Club",
];

/** Next's own route handlers stay real; everything else under /api is the backend. */
const NEXT_ROUTES = ["/api/discovery", "/api/revalidate-events"];

function apiPath(url: URL): string | null {
  if (!url.pathname.startsWith("/api/") || NEXT_ROUTES.some(route => url.pathname.startsWith(route))) return null;
  const path = url.pathname.slice("/api".length);
  return path.endsWith("/") && path !== "/" ? path.slice(0, -1) : path;
}

function startTime(index: number) {
  // Every early event shares one date section, so the first screen is one section like the loading grid.
  // They start at 17:00 UTC (noon or 1 PM in Toronto) on the school's next day, so the event page's
  // date always reads "Tomorrow". Starting a fixed time from now made runs between 8 and 10 PM Toronto
  // cross midnight and split the section; starting on the next UTC day made runs after 8 PM Toronto
  // land two days out, where a long weekday ("Wednesday, November 25") wrapped the date onto a second
  // line on phones.
  const schoolToday = new Intl.DateTimeFormat("en-CA", { timeZone: SCHOOL.timezone }).format(new Date());
  const base = new Date(`${schoolToday}T17:00:00Z`);
  base.setUTCDate(base.getUTCDate() + 1);
  return new Date(base.getTime() + index * 60_000).toISOString();
}

export function makeEvent(index: number) {
  const id = index + 1;
  const startsAt = startTime(index < 40 ? index : index * 90);
  const club = CLUB_NAMES[index % CLUB_NAMES.length]!;
  const title = EVENT_TITLES[index % EVENT_TITLES.length]!;
  return {
    id,
    title,
    // Drawn, as the API's title worker draws the events that fill the featured row (only drawn ones join it).
    title_svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 90"><text x="200" y="60" text-anchor="middle" font-family="Arial,sans-serif" font-weight="bold" font-size="32">${title}</text></svg>`,
    description: index === 0
      ? "Join us for an evening of food, music and friends.\nBring your student card."
      : null,
    location: LOCATIONS[index % LOCATIONS.length],
    map_location: null,
    occurrences: [{ id: id * 10, event_id: id, dtstart_utc: startsAt, dtend_utc: new Date(Date.parse(startsAt) + 2 * 3600_000).toISOString() }],
    price: index % 3 === 0 ? 0 : index % 3 === 1 ? null : 5,
    food: index % 4 === 0 ? ["Pizza"] : [],
    registration: false,
    source_image_url: `${MEDIA}/poster-${id % 4}.png`,
    club_logo_url: `${MEDIA}/logo.png`,
    category: EVENT_CATEGORIES[index % EVENT_CATEGORIES.length],
    club_id: (index % CLUB_NAMES.length) + 1,
    club,
    club_page: "https://example.com/club",
    club_ig: "club",
    school: "uwaterloo",
    featured: false,
    is_directory_event: false,
    added_at: new Date(Date.now() - (index + 3) * 3600_000).toISOString(),
    announced_at: new Date(Date.now() - (index + 3) * 3600_000).toISOString(),
    campus_season_ids: [],
  };
}

export const EVENTS = Array.from({ length: 120 }, (_, index) => makeEvent(index));

function makeClub(index: number) {
  return {
    id: index + 1,
    club_name: CLUB_NAMES[index % CLUB_NAMES.length]!,
    status: "approved",
    categories: [CLUB_CATEGORIES[index % CLUB_CATEGORIES.length]!],
    club_page: "https://example.com/club",
    ig: `club_${index + 1}`,
    discord: index % 2 === 1 ? "https://discord.gg/club" : null,
    club_type: "wusa",
    logo_url: `${MEDIA}/logo.png`,
    school: "uwaterloo",
    event_count: 12 + index,
    // Most clubs have no open position.
    position_count: index % 10 === 0 ? 1 : 0,
    created_at: new Date(Date.now() - (index + 3) * 86_400_000).toISOString(),
  };
}

export const CLUBS = Array.from({ length: 140 }, (_, index) => makeClub(index));
/** As many clubs as Waterloo lists, for a test of a long list. */
export const MANY_CLUBS = Array.from({ length: 632 }, (_, index) => makeClub(index));

export const POSITIONS = Array.from({ length: 110 }, (_, index) => ({
  id: index + 1,
  title: ["VP Events", "Marketing Lead", "Photographer", "Treasurer", "Designer"][index % 5]!,
  description: "Plan and run our weekly events, work with sponsors and lead a team of volunteers through the term.",
  position_type: (["executive", "committee", "volunteer", "staff", "internship"] as const)[index % 5],
  requirements: [],
  club_id: (index % CLUB_NAMES.length) + 1,
  club_name: CLUB_NAMES[index % CLUB_NAMES.length]!,
  club_logo_url: `${MEDIA}/logo.png`,
  source_url: "https://instagram.com/p/example",
  source_image_url: `${MEDIA}/poster-${index % 4}.png`,
  is_active: true,
  added_at: new Date(Date.now() - (index + 3) * 3600_000).toISOString(),
  announced_at: new Date(Date.now() - (index + 3) * 3600_000).toISOString(),
  updated_at: new Date(Date.now() - (index + 3) * 3600_000).toISOString(),
  school: "uwaterloo",
}));

function paginated<T>(items: T[], extra: Record<string, unknown> = {}) {
  return { items, total: items.length, page: 1, page_size: 100, total_pages: 1, ...extra };
}

export class Gate {
  private release!: () => void;
  readonly opened = new Promise<void>((resolve) => { this.release = resolve; });
  open() { this.release(); }
}

export interface Gates {
  /** Held until the loading state has been measured. */
  data: Gate;
  /** Secondary client data (stats, attendees) that real visitors receive a beat later. */
  late: Gate;
}

/** Nothing is held back. */
export function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

let posterImages: Buffer[] | null = null;
async function images() {
  if (posterImages) return posterImages;
  const sizes: [number, number][] = [[1080, 1350], [1080, 1080], [1080, 1920], [1350, 1080]];
  posterImages = await Promise.all(sizes.map(([width, height], index) => sharp({
    create: { width, height, channels: 3, background: { r: 40 + index * 50, g: 90, b: 160 } },
  }).png().toBuffer()));
  return posterImages;
}

/** A signed-in visitor: the API restores their session and lists the club they run. */
export interface Visitor {
  email: string;
  /** Without one, the account has no name yet. */
  name?: string;
  role: "user" | "admin";
  club: (typeof CLUBS)[number] | null;
  /** What the account has of the career tier, read at each request, so a test can change it in between. */
  careerPlans?: () => { premium_member: boolean; premium_billing: boolean };
}

/** Runs club 1, which hosts event 1. */
export const EXECUTIVE: Visitor = { email: "exec@uwaterloo.ca", role: "user", club: CLUBS[0]! };
/** Runs club 2, so event 1 is someone else's. */
export const OTHER_CLUBS_EXECUTIVE: Visitor = { email: "member@uwaterloo.ca", role: "user", club: CLUBS[1]! };
export const ADMIN: Visitor = { email: "admin@wat2do.io", role: "admin", club: null };

interface MockOptions {
  /** Another campus than Waterloo, with its own events. */
  campus?: { slug: string; name: string; timezone: string; events: typeof EVENTS };
  /** Signed in as this visitor; signed out without one. */
  visitor?: Visitor;
  /** The school's directory. */
  clubs?: typeof CLUBS;
  /** The school's positions, which may have a deadline. */
  positions?: ((typeof POSITIONS)[number] & { deadline_date?: string })[];
  /** Fields that event 1 carries in this test only. */
  firstEvent?: Partial<(typeof EVENTS)[number]>;
  /** The school's campus events are open to everyone, and these hosts are not student clubs. */
  nonClubHosts?: { campus: number[] };
  /** The ids of the events that are varsity games in this test only. */
  varsityGames?: number[];
  /** The ids of the events with free food on campus in this test only. */
  freeFood?: number[];
  /** Every school the site lists; the page's own school alone without it. */
  directory?: readonly { slug: string }[];
  /** What answers a message from the bubble, read at each one, so a test can change it in between. */
  messageAnswer?: MessageAnswer;
}

export interface MessageAnswer {
  /** The AI's words; without them only a person will answer. */
  reply?: string;
  events?: typeof EVENTS;
  positions?: typeof POSITIONS;
  /** Why there are no words, and for how long; an API older than the page gives no reason. */
  unanswered?: SiteMessageAnswer["unanswered"];
  /** What else it shows; nothing by itself. */
  cards?: Partial<SiteMessageCards>;
  /** The connection breaks before it, when the message is kept already. */
  lost?: boolean;
  canWriteBack?: boolean;
  /** Held until it opens, for the wait to be seen. */
  gate?: Gate;
  /** The message is turned away with these, one after the other, before anything answers it. */
  refusals?: { status: number; body?: string; headers?: Record<string, string> }[];
  /** What the visitor thinks of it cannot be kept. */
  ratingRefused?: boolean;
}

export async function installMocks(
  page: Page,
  next: NextFixture,
  gates: Gates,
  held: (path: string, url: URL) => boolean,
  { campus, visitor, clubs = CLUBS, positions = POSITIONS, firstEvent, nonClubHosts, varsityGames = [], freeFood = [], directory, messageAnswer = {} }: MockOptions = {},
) {
  const { events: campusEvents, ...campusSchool } = campus ?? { events: EVENTS };
  const school = { ...SCHOOL, ...campusSchool };
  const posters = await images();
  await page.route(`${MEDIA}/**`, async (route) => {
    const name = new URL(route.request().url()).pathname;
    const match = /poster-(\d)/.exec(name);
    await route.fulfill({ contentType: "image/png", body: match ? posters[Number(match[1])]! : posters[1]! });
  });
  await page.route(/googletagmanager\.com|google-analytics\.com/, route => route.abort());
  await page.route("https://www.google.com/maps/embed/**", route => route.fulfill({ contentType: "text/html", body: "<html><body></body></html>" }));

  const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
  await mockApi(page, next, url => apiPath(url) !== null, async (request) => {
    const url = new URL(request.url);
    const path = apiPath(url)!;
    if (held(path, url)) await gates.data.opened;

    if (path === "/meta/constants") {
      return json({
        event_categories: EVENT_CATEGORIES, club_categories: CLUB_CATEGORIES, interests: [],
        interest_to_categories: {}, report_statuses: ["pending", "resolved", "dismissed"],
      });
    }
    if (path === "/meta/daily-reads") return json({ instagram_profiles: 15_364, campus_websites: 184 });
    if (path === "/schools") {
      const listed = { ...school, non_club_hosts: nonClubHosts };
      return json(directory?.map(other => (other.slug === school.slug ? listed : other)) ?? [listed]);
    }
    if (path === `/schools/${school.slug}`) return json(school);
    if (path === "/site-banner") return json(null);
    // The career tier answers so to everybody but the preview account.
    if (path === "/premium") return json({ detail: "Not found" }, 404);
    if (path === "/site-messages/challenge") return json(siteMessageChallenge);
    if (path === "/site-messages") {
      const { reply = null, unanswered = null, events = [], positions = [], canWriteBack = false, gate, lost } = messageAnswer;
      await gate?.opened;
      const refusal = messageAnswer.refusals?.shift();
      if (refusal) return { body: "<html><body>Not from the API</body></html>", ...refusal };
      const cards = { clubs: [], lists: [], places: [], help: null, noted: null, questions: [], ...messageAnswer.cards };
      const event = lost
        ? { type: "reading", cards }
        : {
          type: "answer", reply, message_id: reply === null ? null : randomUUID(), unanswered, events, positions, cards,
          can_write_back: canWriteBack,
        };
      return { status: 201, contentType: "text/event-stream", body: `data: ${JSON.stringify(event)}\n\n` };
    }
    if (/^\/site-messages\/[^/]+\/rating$/.test(path)) {
      await messageAnswer.gate?.opened;
      return messageAnswer.ratingRefused ? json({ detail: "Message not found" }, 404) : { status: 204 };
    }
    if (path === "/discovery-queries" || path === "/interactions/batch" || path === "/reading-map" || path.endsWith("/view")) return { status: 204 };
    if (path === "/auth/refresh") {
      return visitor
        ? json({ access_token: "token", token_type: "bearer", expires_in: 900, user_id: "auth-1" })
        : json({ detail: "Not authenticated" }, 401);
    }
    if (path === "/users/me") {
      return visitor
        ? json({
          id: "user-1", email: visitor.email, full_name: visitor.name ?? null, school: "uwaterloo", role: visitor.role, interests: [], campus_events: false,
          premium_member: false, premium_billing: false, ...visitor.careerPlans?.(),
        })
        : json({ detail: "Not authenticated" }, 401);
    }
    if (path === "/clubs/mine") return json(visitor?.club ? [visitor.club] : []);
    // An event whose tickets are off, at a club that has not connected payouts.
    if (/^\/events\/\d+\/ticketing$/.test(path)) return json(null);
    if (/^\/clubs\/\d+\/payouts$/.test(path)) {
      return json({
        paid_tickets_enabled: false, connected: false, charges_enabled: false, payouts_enabled: false,
        details_submitted: false, requirements_due: [], country: "CA", currency: "cad",
      });
    }
    if (path === "/going-events" || path === "/saved-clubs" || path === "/v1/saved-events") return json([]);
    if (path === "/notifications") return json({ unread_count: 0, notifications: [] });
    if (path === "/events/stats") {
      await gates.late.opened;
      return json(Object.fromEntries(campusEvents.map(event => [String(event.id), { click_count: 10 + event.id, going_count: event.id % 3 }])));
    }
    if (path === "/positions/stats") {
      await gates.late.opened;
      return json(Object.fromEntries(positions.map(position => [String(position.id), { click_count: 5 + position.id }])));
    }
    if (/^\/going-events\/\d+\/attendees$/.test(path)) {
      await gates.late.opened;
      return json({ going_count: 0, attendees: [] });
    }
    if (path === "/events") {
      const clubId = url.searchParams.get("club_ids");
      const items = clubId
        ? campusEvents.slice(0, 30).map(event => ({ ...event, club_id: Number(clubId) }))
        : campusEvents.map(event => ({
          ...event,
          ...(varsityGames.includes(event.id) && { sports_game: true }),
          ...(freeFood.includes(event.id) && { free_food_on_campus: true }),
        }));
      const latest = campusEvents[0]!;
      return json(paginated(items, { latest_added_event: { id: latest.id, title: latest.title, added_at: latest.added_at, club_name: latest.club, club_logo_url: latest.club_logo_url } }));
    }
    const eventMatch = /^\/events\/(\d+)$/.exec(path);
    if (eventMatch) {
      const event = campusEvents.find(item => item.id === Number(eventMatch[1]));
      if (!event) return json({ detail: "Not found" }, 404);
      return json(event.id === 1 ? { ...event, ...firstEvent } : event);
    }
    if (path === "/clubs") return json(paginated(clubs));
    const clubMatch = /^\/clubs\/(\d+)$/.exec(path);
    if (clubMatch) {
      const club = CLUBS.find(item => item.id === Number(clubMatch[1]));
      return club ? json(club) : json({ detail: "Not found" }, 404);
    }
    if (path === "/positions") {
      const clubId = url.searchParams.get("club_id");
      const items = clubId ? positions.filter(position => position.club_id === Number(clubId)) : positions;
      const latest = positions[0]!;
      return json(paginated(items, { latest_added_position: { id: latest.id, title: latest.title, added_at: latest.added_at, club_name: latest.club_name, club_logo_url: latest.club_logo_url } }));
    }
    console.log(`[campus-fixture] unmocked ${request.method} ${path}${url.search}`);
    return json({ detail: "Not mocked" }, 404);
  });
}

/**
 * A returning visitor: their sign-in is cached in this browser, as it is after
 * any earlier visit, so the page can draw them signed in from its first frame.
 */
export async function cacheSignIn(page: Page, visitor: Visitor) {
  const clubs = visitor.club ? [{ id: visitor.club.id, club_name: visitor.club.club_name, school: visitor.club.school }] : [];
  const plans = visitor.careerPlans?.();
  await page.addInitScript(([emailKey, profileKey, profile]) => {
    localStorage.setItem(emailKey, JSON.stringify(profile.email));
    localStorage.setItem(profileKey, JSON.stringify(profile.cached));
  }, [STORAGE_KEYS.USER_EMAIL, STORAGE_KEYS.USER_PROFILE, {
    email: visitor.email,
    cached: {
      id: "user-1", fullName: visitor.name ?? null, avatarUrl: null, faculty: "", interests: [], isFirstYear: false,
      school: "uwaterloo", role: visitor.role, hasClub: clubs.length > 0, clubs,
      clubId: clubs[0]?.id ?? null, clubName: clubs[0]?.club_name ?? null,
      payoutEmail: null, promoterTosAcceptedAt: null, promoterTosVersion: null, campusEvents: false,
      premiumMember: plans?.premium_member ?? false, premiumBilling: plans?.premium_billing ?? false,
    },
  }] as const);
}

/** Makes this address the preview account's: the real one is kept only as a hash. */
export const asPreviewAccount = (page: Page, email: string) =>
  page.addInitScript(([address, hash]) => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = async (algorithm, data) =>
      new TextDecoder().decode(data) === address
        ? Uint8Array.from(hash.match(/../g)!, byte => parseInt(byte, 16)).buffer
        : digest(algorithm, data);
  }, [email, PREVIEW_EMAIL_HASH] as const);

/** Works a filter chip where the page's width put it: in the filter row, or in the More filters sheet, which is closed again. */
export async function withFilter(page: Page, name: string, work: (chip: Locator) => Promise<void>) {
  const bar = page.locator("[data-skeleton-key=filter-bar]:visible");
  await expect(bar).toHaveAttribute("aria-busy", "false");
  const chip = bar.getByRole("button", { name, exact: true });
  // The row refits while fonts and labels arrive, which can still move the chip into the sheet: wait until it stays put.
  await page.evaluate(() => document.fonts.ready.then(() => undefined));
  const places: number[] = [];
  await expect.poll(async () => {
    places.push(await chip.count());
    return places.length > 2 && new Set(places.slice(-3)).size === 1;
  }, { intervals: [100] }).toBe(true);
  if (places.at(-1)! > 0) return work(chip);
  const sheet = page.getByRole("dialog", { name: "More filters", exact: true });
  await bar.getByRole("button", { name: "More filters", exact: true }).click();
  await work(sheet.getByRole("button", { name, exact: true }));
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
}

/** Nothing on the page runs off its side. */
export async function expectNothingCutOff(page: Page) {
  expect(await page.evaluate(() => {
    const scroller = document.querySelector(".main-content-grid") ?? document.documentElement;
    return scroller.scrollWidth - scroller.clientWidth;
  })).toBeLessThanOrEqual(0);
}

/** Lets fonts, lazy chunks, images and entrance animations finish before measuring. */
export async function settle(page: Page) {
  await page.evaluate(async () => {
    await document.fonts.ready;
    const finite = () => document.getAnimations().filter(animation => {
      const timing = animation.effect?.getComputedTiming();
      return animation.playState === "running" && timing && Number.isFinite(timing.endTime as number);
    });
    for (let attempt = 0; attempt < 40 && finite().length > 0; attempt += 1) {
      await new Promise(resolve => setTimeout(resolve, 100));
    }
    // Lazy images below the fold never load; only the first screen's matter.
    const pending = [...document.images].filter(image => !image.complete && image.getBoundingClientRect().top < innerHeight);
    await Promise.race([
      Promise.all(pending.map(image => new Promise(resolve => {
        image.addEventListener("load", resolve, { once: true });
        image.addEventListener("error", resolve, { once: true });
      }))),
      new Promise(resolve => setTimeout(resolve, 3000)),
    ]);
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
  });
  await page.waitForTimeout(300);
}
