import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { compileFunction } from "node:vm";
import type { ReactNode } from "react";
import ts from "typescript";
import nextConfig from "../next.config";
import type { SchoolSummary } from "../src/shared/api/schools.api";
import type { Club, Event, Position } from "../src/shared/types";

// The one setting these pages lack here. The whole env holds artwork past what Linux lets a test worker inherit.
process.env.NEXT_PUBLIC_PROMOTER_PROGRAM = nextConfig.env?.NEXT_PUBLIC_PROMOTER_PROGRAM;

const nodeRequire = createRequire(import.meta.url);
const React = nodeRequire("react") as typeof import("react");
const { createElement } = React;
/** The React the page draws with. It measures itself in layout effects, which a server render skips with a warning. */
const pageReact = { ...React, useLayoutEffect: React.useEffect };
const { renderToString } = nodeRequire("react-dom/server") as typeof import("react-dom/server");

const SRC = fileURLToPath(new URL("../src/", import.meta.url));
const loaded = new Map<string, { exports: unknown }>();
/** Where the pages below are opened; the router itself only exists inside Next. */
let pathname = "/events";
let search = "";
const router = { push() {}, replace() {}, prefetch() {}, back() {} };
const navigation = {
  usePathname: () => pathname,
  useRouter: () => router,
  useParams: () => ({}),
  useSearchParams: () => new URLSearchParams(search),
};

function sourceFile(path: string): string | undefined {
  return ["", ".tsx", ".ts", "/index.tsx", "/index.ts"].map((suffix) => path + suffix)
    .find((file) => /\.tsx?$/.test(file) && existsSync(file));
}

/**
 * A source module with everything it imports, the app's own code throughout. The
 * test runner's loader turns JSX into its component-test objects, so each file is
 * compiled here instead, in this realm so the whole page reads one clock.
 */
function load(file: string): unknown {
  const cached = loaded.get(file);
  if (cached) return cached.exports;
  const { outputText } = ts.transpileModule(readFileSync(file, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const module = { exports: {} };
  loaded.set(file, module);
  const requireNear = createRequire(file);
  const requireSource = (id: string): unknown => {
    if (id.endsWith(".css")) return {};
    if (/\.(png|webp|svg|jpg)$/.test(id)) return { src: "/image.png", width: 57, height: 40 };
    if (id === "next/navigation") return navigation;
    // Production serves images unoptimized (next.config.ts), so any poster host renders.
    if (id === "next/image") return { __esModule: true, default: ({ src, alt }: { src: string; alt: string }) => createElement("img", { src, alt }) };
    if (id === "react") return pageReact;
    const source = id.startsWith("@/") ? sourceFile(SRC + id.slice(2))
      : id.startsWith(".") ? sourceFile(fileURLToPath(new URL(id, `file://${file}`))) : undefined;
    return source ? load(source) : requireNear(id.startsWith("@/") ? SRC + id.slice(2) : id);
  };
  compileFunction(outputText, ["exports", "module", "require"], { filename: file })(module.exports, module, requireSource);
  return module.exports;
}
const source = <Module>(path: string) => load(sourceFile(SRC + path)!) as Module;

const { ClientProviders } = source<typeof import("../src/app/client-providers")>("app/client-providers");
const { AppLayout } = source<typeof import("../src/app/AppLayout")>("app/AppLayout");
const { SiteBannerStrip } = source<typeof import("../src/app/SiteBannerStrip")>("app/SiteBannerStrip");
const { EventsPageContainer } = source<typeof import("../src/features/events/pages/EventsPageContainer")>("features/events/pages/EventsPageContainer");
const { EventDetailsPageContainer } = source<typeof import("../src/features/events/pages/EventDetailsPageContainer")>("features/events/pages/EventDetailsPageContainer");
const { ClubsPage } = source<typeof import("../src/features/clubs/pages/ClubsPage")>("features/clubs/pages/ClubsPage");
const { ClubDetailsPage } = source<typeof import("../src/features/clubs/pages/ClubDetailsPage")>("features/clubs/pages/ClubDetailsPage");
const { ClubEventsGrid } = source<typeof import("../src/features/events/components/ClubEventsGrid")>("features/events/components/ClubEventsGrid");
const { PositionsPage } = source<typeof import("../src/features/positions/pages/PositionsPage")>("features/positions/pages/PositionsPage");
const { ClubPositionsGrid } = source<typeof import("../src/features/positions/components/ClubPositionsGrid")>("features/positions/components/ClubPositionsGrid");
const { DiscoveryLoading } = source<typeof import("../src/app/routes/DiscoveryLoading")>("app/routes/DiscoveryLoading");
const { default: i18n } = source<typeof import("../src/shared/lib/i18n")>("shared/lib/i18n");
const { buildEventFeedFirstScreen } = source<typeof import("../src/features/events/lib/eventFeedFirstScreen")>("features/events/lib/eventFeedFirstScreen");

const HOUR_MS = 3_600_000;
const TORONTO = "America/Toronto";
/** Thursday, December 10, 10:30 PM in Toronto: the server draws the page. */
const DRAWN_AT = Date.parse("2026-12-11T03:30:00Z");
/** How old the HTML CloudFront answers with can be when a browser hydrates it: here at 12:30 AM on Friday. */
const CACHED_MS = 2 * HOUR_MS;

/** Runs `read` with every clock on the page, `Date.now()` and `new Date()`, standing at `nowMs`. */
function at<Result>(nowMs: number, read: () => Result): Result {
  const RealDate = globalThis.Date;
  class StoppedDate extends RealDate {
    constructor(...value: [] | ConstructorParameters<typeof RealDate>) {
      if (value.length === 0) super(nowMs);
      else super(...value);
    }
    static now() { return nowMs; }
  }
  globalThis.Date = StoppedDate as DateConstructor;
  try {
    return read();
  } finally {
    globalThis.Date = RealDate;
  }
}

const iso = (hoursFromDraw: number) => new Date(DRAWN_AT + hoursFromDraw * HOUR_MS).toISOString();
const uwaterloo = {
  slug: "uwaterloo", name: "University of Waterloo", primary_color: "#000000", secondary_color: "#FFD54F", timezone: TORONTO, language: "en",
} as SchoolSummary;

/** An event with its sessions as [starts, ends] in hours from the server's draw. */
function event(id: number, title: string, sessions: [number, number][], overrides: Partial<Event> = {}): Event {
  return {
    id, title, school: "uwaterloo", club: "Design Club", club_id: 9, added_at: iso(-200), announced_at: iso(-200),
    occurrences: sessions.map(([starts, ends], index) => ({ id: `${id}-${index}`, event_id: id, dtstart_utc: iso(starts), dtend_utc: iso(ends) })),
    category: "Arts & Culture", price: 0, food: [], registration: false, campus_season_ids: [], ...overrides,
  } as unknown as Event;
}

const WEEK_HOURS = 7 * 24;
const EVENTS = [
  event(1, "Late film", [[1, 4]]),
  event(2, "Board games", [[-2, 1]]),
  event(3, "Friday breakfast", [[11, 12]]),
  // Tonight's session ends before the browser reads the page, so next week's is then its next.
  event(4, "Weekly jam", [[-1, 0.5], [WEEK_HOURS - 3, WEEK_HOURS]]),
  event(5, "Saturday hike", [[36, 40]]),
  event(6, "Just announced", [[60, 62]], { added_at: iso(-23), announced_at: iso(-23) }),
  event(7, "Just moved", [[61, 63]], { last_source_changed_at: iso(-23) } as Partial<Event>),
  event(8, "Gala", [[12, 14]], { featured: true, source_image_url: "https://cdn.example.com/gala.png", title_svg: '<svg viewBox="0 0 100 40"><text x="50" y="20">Gala</text></svg>' } as Partial<Event>),
];

/** The page's HTML while the machine drawing it reads `nowMs`, from what the server sent at `renderedAtMs`. */
function html(nowMs: number, path: string, page: () => ReactNode, renderedAtMs = DRAWN_AT): string {
  pathname = path;
  return at(nowMs, () => renderToString(createElement(ClientProviders, {
    initialSchool: "uwaterloo", initialSchools: [uwaterloo], initialBuildings: null, renderedAtMs,
    children: [
      createElement(SiteBannerStrip, {
        key: "banner",
        ctaHref: "https://www.instagram.com/p/example/",
        content: {
          kind: "partnerEvent", partnerName: "Dip & Drink", discountPercent: 20, discountCode: "WAT2DO", venue: null,
          occurrence: { dtstart_utc: iso(12), dtend_utc: iso(14) }, timeZone: TORONTO, linksTo: "instagramPost",
        },
      }),
      createElement(AppLayout, { key: "page", children: page() }),
    ],
  })));
}

/** Runs `read` in a browser already in French, as it is when a page's content arrives after the reader's language. */
function inFrench<Result>(read: () => Result): Result {
  void i18n.changeLanguage("fr");
  try {
    return read();
  } finally {
    void i18n.changeLanguage("en");
  }
}

/** Runs `read` as on a page that has hydrated: its clock and language are the browser's. */
function onceHydrated<Result>(read: () => Result): Result {
  const { useSyncExternalStore } = pageReact;
  // Those two snapshots alone: the others read a document, which there is none of here.
  pageReact.useSyncExternalStore = (_subscribe, getSnapshot, getServerSnapshot) => {
    const server = getServerSnapshot!();
    return typeof server === "function" || server === "en" ? getSnapshot() : server;
  };
  try {
    return read();
  } finally {
    pageReact.useSyncExternalStore = useSyncExternalStore;
  }
}

/** What a reader sees, one piece of text per line, so a failure names the words that differ. */
const words = (markup: string) => markup.replaceAll("<!-- -->", "").split(/<[^>]*>/).filter((text) => text.trim());

/** While it hydrates, React reads the same server snapshots a server render does, so the browser's first pass is one more. */
function expectSameHtml(path: string, page: () => ReactNode, drawnAt = DRAWN_AT) {
  const server = html(drawnAt, path, page, drawnAt);
  const browser = () => html(drawnAt + CACHED_MS, path, page, drawnAt);
  for (const firstPass of [browser(), inFrench(browser)]) {
    expect(words(firstPass)).toEqual(words(server));
    expect(firstPass).toBe(server);
  }
  return server;
}

const directory = <Item>(items: Item[]) => ({
  items, total: items.length, page: 1, page_size: items.length, total_pages: 1, generated_at: DRAWN_AT, latest_added_event: null,
});
const club = {
  id: 9, club_name: "Design Club", status: "approved", categories: [], club_type: "club", school: "uwaterloo", event_count: 8, position_count: 3, verified: false,
} as unknown as Club;
const position = (id: number, title: string, overrides: Partial<Position> = {}) => ({
  id, title, description: "Join us", position_type: "committee", requirements: [], club_id: 9, club_name: "Design Club", school: "uwaterloo",
  source_url: "https://www.instagram.com/p/example/", is_active: true, added_at: iso(-200), announced_at: iso(-200), updated_at: iso(-200), ...overrides,
}) as Position;
const POSITIONS = [
  position(1, "Design lead", { added_at: iso(-23), announced_at: iso(-23) }),
  position(2, "Treasurer", { deadline_date: "2026-12-10" }),
  position(3, "Editor", { updated_at: iso(-23) }),
];

const firstScreen = at(DRAWN_AT, () => buildEventFeedFirstScreen(directory(EVENTS), "uwaterloo", () => TORONTO, DRAWN_AT));
const eventsPage = () => createElement(EventsPageContainer, { firstScreen, initialSchool: "uwaterloo" });

test("the events page hydrates two hours later to the very HTML the server drew", () => {
  const server = expectSameHtml("/events", eventsPage);
  expect(words(server)).toEqual(expect.arrayContaining(["Live", "NEW", "UPDATED", "Today", "Tomorrow", "added 23 hours ago"]));
  // Cached HTML never counts down to a start.
  expect(server).not.toContain("Starts in");
});

test("once it has hydrated, the events page reads the browser's clock", () => {
  const now = DRAWN_AT + CACHED_MS;
  const mounted = onceHydrated(() => html(now, "/events", eventsPage));
  expect(words(mounted)).toEqual(words(html(now, "/events", eventsPage, now)));
  expect(words(mounted)).toContain("added 1 day ago");
});

test("once it has hydrated, the events page is in the reader's language", () => {
  const mounted = inFrench(() => onceHydrated(() => html(DRAWN_AT, "/events", eventsPage)));
  expect(words(mounted)).toEqual(expect.arrayContaining(["Français", "Demain", "dimanche 13 déc."]));
});

test("the events page's loading state hydrates to the server's HTML", () => {
  expectSameHtml("/events", () => createElement(DiscoveryLoading, { resource: "events" }));
});

for (const item of EVENTS) {
  test(`an event's page hydrates to the server's HTML: ${item.title}`, () => {
    expectSameHtml(`/events/${item.id}`, () => createElement(EventDetailsPageContainer, { eventId: item.id, initialEvent: item }));
  });
}

test("an event whose source was taken down has no link, and says so until it is over", () => {
  const POST = "https://www.instagram.com/p/DdAXsmxkarQ/";
  const PAGE = "https://calendar.example.edu/event/12";
  const read = (hours: number, overrides: Partial<Event>) => {
    const item = { ...EVENTS[0], occurrences: [{ ...EVENTS[0].occurrences[0], dtstart_utc: iso(hours), dtend_utc: iso(hours + 2) }], ...overrides } as Event;
    return expectSameHtml(`/events/${item.id}`, () => createElement(EventDetailsPageContainer, { eventId: item.id, initialEvent: item }));
  };
  const there = read(48, { source_url: POST });
  expect(there).toContain(`href="${POST}"`);
  expect(words(there)).not.toContain("The club has taken down its post about this event.");

  const gone = read(48, { source_url: POST, source_gone: true });
  expect(gone).not.toContain(`href="${POST}"`);
  expect(words(gone)).toContain("The club has taken down its post about this event.");
  expect(words(read(48, { source_url: PAGE, source_gone: true }))).toContain("The page this event was listed on has been taken down.");

  const over = read(-48, { source_url: POST, source_gone: true });
  expect(over).not.toContain(POST);
  expect(words(over)).not.toContain("Source URL");
});

test("a club's page leaves out the links that lead nowhere", () => {
  const linked = { ...club, club_page: "https://design.example.edu/", ig: "designclub", discord: "https://discord.gg/design" } as Club;
  const read = (gone_links?: string[]) => expectSameHtml("/clubs/9", () => createElement(ClubDetailsPage, {
    clubId: 9, initialClub: { ...linked, gone_links }, schoolName: "University of Waterloo", events: null, positions: null,
  }));
  const links = [linked.club_page, "https://instagram.com/designclub", linked.discord];
  const shown = (html: string) => links.filter((link) => html.includes(`href="${link}"`));
  expect(shown(read())).toEqual(links);
  expect(shown(read(["ig"]))).toEqual([links[0], links[2]]);
  expect(shown(read(["club_page", "ig", "discord"]))).toEqual([]);
});

test("the clubs page hydrates to the server's HTML, across New Year too", () => {
  const page = () => createElement(ClubsPage, { initialDirectory: directory([club]), initialSchool: "uwaterloo" });
  expectSameHtml("/clubs", page);
  expect(words(expectSameHtml("/clubs", page, Date.parse("2026-12-31T23:00:00Z")))).toContain("© 2026 Wat2Do");
});

test("a club's page hydrates to the server's HTML, on either tab", () => {
  for (const tab of ["", "tab=positions"]) {
    search = tab;
    expectSameHtml("/clubs/9", () => createElement(ClubDetailsPage, {
      clubId: 9, initialClub: club, schoolName: "University of Waterloo",
      events: createElement(ClubEventsGrid, { clubId: 9, school: "uwaterloo", initialEvents: EVENTS }),
      positions: createElement(ClubPositionsGrid, { clubId: 9, school: "uwaterloo", initialPositions: POSITIONS }),
    }));
  }
  search = "";
});

test("the positions page hydrates to the server's HTML", () => {
  const server = expectSameHtml("/positions", () => createElement(PositionsPage, { initialDirectory: directory(POSITIONS), initialSchool: "uwaterloo" }));
  expect(words(server)).toEqual(expect.arrayContaining(["Treasurer", "NEW", "UPDATED", "added 23 hours ago"]));
});
