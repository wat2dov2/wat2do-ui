import { test } from "next/experimental/testmode/playwright.js";
import { expect, type APIRequestContext, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { mockApi } from "./api-fixture";

/*
 * What a crawler reads in the server's HTML, with no script run: every public
 * page puts its title and canonical in the head, whoever asks, and a missing or
 * misplaced record answers with a real status code instead of a 200 page.
 */

const BASE = "http://127.0.0.1:3000";
const USER_AGENTS = {
  curl: "curl/8.7.1",
  chrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  googlebot: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
};

const SCHOOL = {
  slug: "uwaterloo", timezone: "America/Toronto", name: "University of Waterloo", primary_color: "#6b238e",
  secondary_color: "#ffd54f", email_domains: ["uwaterloo.ca"], language: "en", faculties: ["Engineering"], event_seasons: [],
};
// Waterloo's nearest campus, so its footer links it.
const NEARBY_SCHOOL = { ...SCHOOL, slug: "wlu", name: "Wilfrid Laurier University", email_domains: ["mylaurier.ca"] };
/** Each school's own profile (`/schools/<slug>`), the hidden test school's included; the directory lists only live ones. */
const SCHOOL_PROFILES: Record<string, object> = {
  uwaterloo: { ...SCHOOL, hidden: false },
  wlu: { ...NEARBY_SCHOOL, hidden: false },
  utm: { ...SCHOOL, slug: "utm", name: "University of Toronto Mississauga", hidden: false },
  testu: { ...SCHOOL, slug: "testu", name: "Test University", hidden: true },
};
const startsAt = new Date(Date.now() + 2 * 86_400_000).toISOString();
const EVENT = {
  id: 1, title: "Board Game Social", description: "Pizza and board games in the Comfy Lounge.", location: "MC Comfy Lounge",
  map_location: null, occurrences: [{ id: 10, event_id: 1, dtstart_utc: startsAt, dtend_utc: new Date(Date.parse(startsAt) + 7_200_000).toISOString() }],
  price: 0, food: ["Pizza"], registration: false, source_image_url: null, club_logo_url: null, category: "Games & Recreation",
  club_id: 1, club: "Board Games Club", club_page: "https://example.com/club", club_ig: "boardgames", school: "uwaterloo",
  featured: false, is_directory_event: false, added_at: new Date().toISOString(), campus_season_ids: [],
};
const CLUB = {
  id: 1, club_name: "Board Games Club", status: "approved", categories: ["Games & Recreation"], club_page: "https://example.com/club",
  ig: "boardgames", discord: null, club_type: "wusa", logo_url: null, school: "uwaterloo", event_count: 1, position_count: 1,
  created_at: new Date().toISOString(),
};
const POSITION = {
  id: 1, title: "VP Events", description: "Plan and run our weekly game nights.", position_type: "executive", requirements: [],
  club_id: 1, club_name: CLUB.club_name, club_logo_url: null, source_url: "https://instagram.com/p/example", source_image_url: null,
  is_active: true, added_at: new Date().toISOString(), school: "uwaterloo",
};

/** Next's own route handlers stay real; everything else under /api is the backend. */
const NEXT_ROUTES = ["/api/discovery", "/api/revalidate-events"];

const PAGE_DATA = /^\/(events|clubs|positions)(\/\d+)?$/;

function paginated<T>(items: T[]) {
  return { items, total: items.length, page: 1, page_size: 100, total_pages: 1 };
}

async function installMocks(page: Page, next: NextFixture) {
  await mockApi(page, next, url => url.pathname.startsWith("/api/") && !NEXT_ROUTES.some(route => url.pathname.startsWith(route)), async (request) => {
    const url = new URL(request.url);
    const path = url.pathname.slice("/api".length).replace(/(.)\/$/, "$1");
    const json = (body: unknown, status = 200) => ({ status, contentType: "application/json", body: JSON.stringify(body) });
    // The page's own records arrive well after the layout's, as they can from the real API, so a
    // page that streamed its metadata would already have closed its head without them.
    if (PAGE_DATA.test(path)) await new Promise(resolve => setTimeout(resolve, 500));
    if (path === "/schools") return json([SCHOOL, NEARBY_SCHOOL]);
    if (path.startsWith("/schools/")) {
      const profile = SCHOOL_PROFILES[path.slice("/schools/".length)];
      return profile ? json(profile) : json({ detail: "School not found" }, 404);
    }
    if (path === "/site-banner") return json(null);
    if (path === "/events") return json(paginated([EVENT]));
    if (path === "/events/1") return json(EVENT);
    if (path === "/clubs") return json(paginated([CLUB]));
    if (path === "/clubs/1") return json(CLUB);
    if (path === "/positions") return json(paginated([POSITION]));
    return json({ detail: "Not found" }, 404);
  });
}

/** The page as a crawler fetches it: one plain request, redirects not followed. */
function fetchServerHtml(
  request: APIRequestContext,
  proxyPort: number,
  path: string,
  { userAgent = USER_AGENTS.chrome, host }: { userAgent?: string; host?: string } = {},
) {
  return request.get(`${BASE}${path}`, {
    maxRedirects: 0,
    headers: {
      "user-agent": userAgent,
      // Next's test mode answers this request's server fetches with the mocks above.
      "next-test-proxy-port": String(proxyPort),
      "next-test-data": test.info().testId,
      ...(host ? { "x-forwarded-host": host } : {}),
    },
  });
}

for (const path of ["/events", "/clubs", "/positions", "/events/1", "/clubs/1"]) {
  test(`${path} puts one title and one canonical in the head for every reader`, async ({ page, next, request, _nextWorker }) => {
    await installMocks(page, next);
    for (const [reader, userAgent] of Object.entries(USER_AGENTS)) {
      const response = await fetchServerHtml(request, _nextWorker.proxyPort, path, { userAgent });
      expect(response.status(), reader).toBe(200);
      const html = await response.text();
      const headEnd = html.indexOf("</head>");
      for (const tag of ["<title", 'rel="canonical"', 'name="robots"']) {
        const at = html.indexOf(tag);
        expect(at, `${reader}: ${tag} is in the HTML`).toBeGreaterThanOrEqual(0);
        expect(at, `${reader}: ${tag} comes before </head>`).toBeLessThan(headEnd);
        expect(html.split(tag).length - 1, `${reader}: one ${tag}`).toBe(1);
      }
    }
  });
}

test("a missing event or club answers 404", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  for (const path of ["/events/999999998", "/clubs/999999998"]) {
    const response = await fetchServerHtml(request, _nextWorker.proxyPort, path);
    expect(response.status(), path).toBe(404);
    expect(await response.text(), path).toContain('<meta name="robots" content="noindex"');
  }
});

test("an event or club opened on another school's site moves there for good", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  for (const path of ["/events/1", "/clubs/1"]) {
    const response = await fetchServerHtml(request, _nextWorker.proxyPort, path, { host: "utm.wat2do.io" });
    expect(response.status(), path).toBe(308);
    expect(response.headers().location, path).toBe(`https://uwaterloo.wat2do.io${path}`);
  }
});

test("a made-up school's site answers 404 on every page; a hidden school's opens, out of search; neither has a sitemap", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  for (const path of ["/landing", "/events"]) {
    const unknown = await fetchServerHtml(request, _nextWorker.proxyPort, path, { host: "zzqseotest.wat2do.io" });
    expect(unknown.status(), path).toBe(404);
    expect(await unknown.text(), path).toContain('<meta name="robots" content="noindex"');

    const hidden = await fetchServerHtml(request, _nextWorker.proxyPort, path, { host: "testu.wat2do.io" });
    expect(hidden.status(), path).toBe(200);
    expect(hidden.headers()["x-robots-tag"], path).toBe("noindex");
    expect(await hidden.text(), path).toMatch(/<meta name="robots" content="noindex, follow"/);
  }
  for (const host of ["zzqseotest.wat2do.io", "testu.wat2do.io"]) {
    expect((await fetchServerHtml(request, _nextWorker.proxyPort, "/sitemap.xml", { host })).status(), host).toBe(404);
    expect(await (await fetchServerHtml(request, _nextWorker.proxyPort, "/robots.txt", { host })).text(), host).toContain("Disallow: /");
  }
  // A live school's site stays in search.
  const live = await fetchServerHtml(request, _nextWorker.proxyPort, "/events", { host: "uwaterloo.wat2do.io" });
  expect(live.status()).toBe(200);
  expect(live.headers()["x-robots-tag"]).toBeUndefined();
});

/** The text of every h1 in the HTML, tags stripped. */
function headings(html: string): string[] {
  return [...html.matchAll(/<h1[^>]*>([\s\S]*?)<\/h1>/g)].map(match => match[1].replace(/<[^>]+>/g, ""));
}

test("each list page has one h1 naming its school, then a dated lead naming it again", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  for (const [path, heading] of [
    ["/events", "University of Waterloo events"],
    ["/clubs", "University of Waterloo clubs"],
    ["/positions", "University of Waterloo club positions"],
  ]) {
    const html = await (await fetchServerHtml(request, _nextWorker.proxyPort, path)).text();
    expect(headings(html), path).toEqual([heading]);
    const afterHeading = html.slice(html.indexOf("</h1>"));
    expect(afterHeading.replace(/<[^>]+>/g, "").slice(0, 200), path).toMatch(/at University of Waterloo.*, updated /);
    expect(afterHeading.slice(0, 2000), path).toMatch(/<time dateTime="\d{4}-\d{2}-\d{2}T[^"]+"[^>]*>[A-Z][a-z]+ \d{1,2}<\/time>/i);
  }
  // An event's or club's loading state streams ahead of the page with no heading of its own.
  for (const path of ["/events/1", "/clubs/1"]) {
    expect(headings(await (await fetchServerHtml(request, _nextWorker.proxyPort, path)).text()), path).toHaveLength(1);
  }
});

test("every school page's footer links the campus hub and the nearest campuses", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  const html = await (await fetchServerHtml(request, _nextWorker.proxyPort, "/clubs")).text();
  expect(html).toContain('href="https://wat2do.io/schools"');
  expect(html).toContain('href="https://wlu.wat2do.io/events"');
});

test("the campus hub lists every school on wat2do.io, and a school's site sends its /schools there", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  const hub = await fetchServerHtml(request, _nextWorker.proxyPort, "/schools", { host: "wat2do.io" });
  expect(hub.status()).toBe(200);
  const html = await hub.text();
  expect(html).toContain('<link rel="canonical" href="https://wat2do.io/schools"/>');
  expect(headings(html)).toEqual(["Every campus on Wat2Do"]);
  expect(html).toContain('href="https://uwaterloo.wat2do.io/events">University of Waterloo events</a>');
  expect(html).toContain('href="https://wlu.wat2do.io/events">Wilfrid Laurier University events</a>');

  const moved = await fetchServerHtml(request, _nextWorker.proxyPort, "/schools", { host: "uwaterloo.wat2do.io" });
  expect(moved.status()).toBe(308);
  expect(moved.headers().location).toBe("https://wat2do.io/schools");
});

test("wat2do.io's robots.txt and sitemap.xml lead to every school's sitemap; a school's own lead to its pages", async ({ page, next, request, _nextWorker }) => {
  await installMocks(page, next);
  const fetchText = async (path: string, host: string) => {
    const response = await fetchServerHtml(request, _nextWorker.proxyPort, path, { host });
    expect(response.status(), `${host}${path}`).toBe(200);
    return response.text();
  };
  expect(await fetchText("/robots.txt", "wat2do.io")).toContain("Sitemap: https://wat2do.io/sitemap.xml");
  const index = await fetchText("/sitemap.xml", "wat2do.io");
  expect([...index.matchAll(/<loc>([^<]+)<\/loc>/g)].map(match => match[1])).toEqual([
    "https://wat2do.io/brand-sitemap.xml",
    "https://uwaterloo.wat2do.io/sitemap.xml",
    "https://wlu.wat2do.io/sitemap.xml",
  ]);
  expect(await fetchText("/brand-sitemap.xml", "wat2do.io")).toContain("<loc>https://wat2do.io/schools</loc>");

  expect(await fetchText("/robots.txt", "uwaterloo.wat2do.io")).toContain("Sitemap: https://uwaterloo.wat2do.io/sitemap.xml");
  const schoolSitemap = await fetchText("/sitemap.xml", "uwaterloo.wat2do.io");
  expect(schoolSitemap).toContain("<urlset");
  expect(schoolSitemap).toContain("<loc>https://uwaterloo.wat2do.io/events/1</loc>");
  const noBrandSitemap = await fetchServerHtml(request, _nextWorker.proxyPort, "/brand-sitemap.xml", { host: "uwaterloo.wat2do.io" });
  expect(noBrandSitemap.status()).toBe(404);
});

