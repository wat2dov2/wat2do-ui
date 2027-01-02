import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { writeFile } from "node:fs/promises";
import {
  ADMIN, EVENTS, EXECUTIVE, Gate, MANY_CLUBS, OTHER_CLUBS_EXECUTIVE, VIEWPORTS, cacheSignIn, installMocks, settle, type Gates,
} from "./campus-fixture";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";

/*
 * Loading states must hold the exact layout of what replaces them.
 *
 * The campus fixture (campus-fixture.ts) follows what a campus usually shows,
 * and loading states are drawn for that usual case, so content far from it (a
 * one-event club, a very long description) can still differ below the first
 * lines.
 *
 * Each surface is opened with its data held back, so the loading state paints
 * first; then the data is released. A page whose title waits on its data sends
 * nothing until that data is in, so its loading state is measured where it
 * shows: on the in-app navigation to it. Every element marked `data-skeleton-key`
 * on both sides must keep its box (within 1px) across the swap, and the page
 * must record no layout shift while it loads, swaps and settles. The events
 * list paints its server-rendered first screen before the complete feed
 * arrives, so that first screen is held to the same standard. A club page waits
 * for its events and draws them with its header. The top bar is
 * also loaded with its HTML paused partway through, as a slow CPU or network
 * can leave it, and must not shift either. The back-to-top corner must keep its
 * place however the text around it measures.
 *
 * A long list draws its first cards and mounts the rest on its own, so a reader
 * who scrolls through it, or jumps to its end, never reaches the loading cards
 * that close it until then.
 */

const BASE = process.env.SKELETON_LAYOUT_BASE_URL ?? "http://127.0.0.1:3000";
const TOLERANCE_PX = 1;
const REPORT_ONLY = process.env.SKELETON_LAYOUT_REPORT === "1";

/** A landmark's box; `label` names a filter control in reports and is not compared. */
type Box = { x: number; y: number; w: number; h: number; label?: string };
type Shift = { value: number; hadRecentInput: boolean; t: number; sources: { node: string; prev: Box; cur: Box }[] };

const OBSERVE_SHIFTS = () => {
  const describe = (node: Node | null): string => {
    if (!(node instanceof Element)) return node ? node.nodeName : "null";
    const key = node.getAttribute("data-skeleton-key") ?? node.getAttribute("data-slot");
    const classes = typeof node.className === "string" ? node.className.split(/\s+/).slice(0, 4).join(".") : "";
    return `${node.tagName.toLowerCase()}${key ? `[${key}]` : ""}${classes ? `.${classes}` : ""}`;
  };
  const rect = (r: DOMRectReadOnly) => ({ x: r.x, y: r.y, w: r.width, h: r.height });
  const shifts: unknown[] = [];
  (window as unknown as { __shifts: unknown[] }).__shifts = shifts;
  new PerformanceObserver((list) => {
    for (const entry of list.getEntries() as unknown as Array<{ value: number; hadRecentInput: boolean; startTime: number; sources: Array<{ node: Node | null; previousRect: DOMRectReadOnly; currentRect: DOMRectReadOnly }> }>) {
      shifts.push({
        value: entry.value, hadRecentInput: entry.hadRecentInput, t: entry.startTime,
        sources: entry.sources.map(source => ({ node: describe(source.node), prev: rect(source.previousRect), cur: rect(source.currentRect) })),
      });
    }
  }).observe({ type: "layout-shift", buffered: true });
};

/** Boxes of every marked landmark that is rendered, keyed by name and occurrence. */
async function landmarks(page: Page, within?: string): Promise<Record<string, Box>> {
  return page.evaluate((scope) => {
    const root = scope ? document.querySelector(scope) : document;
    const result: Record<string, { x: number; y: number; w: number; h: number; label?: string }> = {};
    const seen = new Map<string, number>();
    // Filter controls are compared one by one: a chip that appears late pushes the rest along.
    const chips = "[data-slot=filter-bar-control], [data-skeleton-key=filter-bar] [data-slot=select-trigger]";
    for (const element of root?.querySelectorAll<HTMLElement>(`[data-skeleton-key], ${chips}`) ?? []) {
      const key = element.dataset.skeletonKey ?? "filter-control";
      const index = seen.get(key) ?? 0;
      seen.set(key, index + 1);
      const r = element.getBoundingClientRect();
      if (r.width === 0 && r.height === 0) continue;
      result[`${key}#${index}`] = { x: r.x, y: r.y, w: r.width, h: r.height, label: element.dataset.skeletonKey ? undefined : element.textContent?.trim() };
    }
    return result;
  }, within ?? null);
}

/** A name or school runs as wide as its text, which no placeholder can know; everything else is exact. */
const TEXT_WIDTH_KEYS = new Set(["page-title", "page-description"]);

interface Comparison {
  compared: number;
  maxDelta: number;
  worst: string | null;
  mismatched: { key: string; loading: Box; loaded: Box; delta: number }[];
  loadingOnly: string[];
  loadedOnly: string[];
}

function compare(loading: Record<string, Box>, loaded: Record<string, Box>, viewportHeight: number): Comparison {
  const inView = (box: Box) => box.y < viewportHeight && box.y + box.h > 0;
  const result: Comparison = { compared: 0, maxDelta: 0, worst: null, mismatched: [], loadingOnly: [], loadedOnly: [] };
  for (const [key, before] of Object.entries(loading)) {
    if (!inView(before)) continue;
    const after = loaded[key];
    if (!after) { result.loadingOnly.push(key); continue; }
    result.compared += 1;
    const widthDelta = TEXT_WIDTH_KEYS.has(key.split("#")[0]!) ? 0 : Math.abs(before.w - after.w);
    const delta = Math.max(Math.abs(before.x - after.x), Math.abs(before.y - after.y), widthDelta, Math.abs(before.h - after.h));
    if (delta > result.maxDelta) { result.maxDelta = delta; result.worst = key; }
    if (delta > TOLERANCE_PX) result.mismatched.push({ key, loading: before, loaded: after, delta: Math.round(delta * 10) / 10 });
  }
  for (const [key, after] of Object.entries(loaded)) {
    if (inView(after) && !loading[key]) result.loadedOnly.push(key);
  }
  return result;
}

async function shiftsSince(page: Page, since = 0): Promise<{ cls: number; shifts: Shift[] }> {
  const shifts = (await page.evaluate(() => (window as unknown as { __shifts: unknown[] }).__shifts)) as Shift[];
  const counted = shifts.filter(shift => !shift.hadRecentInput && shift.t >= since);
  return { cls: counted.reduce((sum, shift) => sum + shift.value, 0), shifts: counted };
}

async function report(name: string, comparison: Comparison, cls: number, shifts: Shift[]) {
  const info = test.info();
  const summary = { surface: name, compared: comparison.compared, maxDelta: Math.round(comparison.maxDelta * 10) / 10, worst: comparison.worst, cls: Math.round(cls * 10000) / 10000,
    mismatched: comparison.mismatched, loadingOnly: comparison.loadingOnly, loadedOnly: comparison.loadedOnly, shifts };
  console.log(`[skeleton-layout] ${name}: max box delta ${summary.maxDelta}px (${summary.worst ?? "-"}), CLS ${summary.cls}, `
    + `${comparison.compared} compared, ${comparison.mismatched.length} moved, ${comparison.loadingOnly.length} loading-only, ${comparison.loadedOnly.length} loaded-only`);
  const body = JSON.stringify(summary, null, 2);
  await writeFile(info.outputPath(`${name}.json`), body);
  await info.attach(`${name}.json`, { body, contentType: "application/json" });
  if (REPORT_ONLY) return;
  expect(comparison.mismatched, `${name}: landmarks that moved across the swap`).toEqual([]);
  expect(comparison.loadingOnly, `${name}: loading landmarks with no loaded counterpart`).toEqual([]);
  expect(comparison.loadedOnly, `${name}: loaded landmarks with no loading counterpart`).toEqual([]);
  expect(cls, `${name}: cumulative layout shift`).toBe(0);
}

/** Measures the loading state, releases the data, and measures what replaced it. */
async function measureSwap(page: Page, gates: Gates, loaded: string, name: string, viewportHeight: number, since = 0) {
  await settle(page);
  const loadingBoxes = await landmarks(page);
  if (REPORT_ONLY) await page.screenshot({ path: test.info().outputPath(`${name}-loading.png`) });

  gates.data.open();
  await page.locator(loaded).first().waitFor();
  await settle(page);
  gates.late.open();
  await page.waitForLoadState("networkidle");
  await settle(page);
  const loadedBoxes = await landmarks(page);
  if (REPORT_ONLY) await page.screenshot({ path: test.info().outputPath(`${name}-loaded.png`) });

  return { ...(await shiftsSince(page, since)), comparison: compare(loadingBoxes, loadedBoxes, viewportHeight) };
}

/**
 * The events page's HTML carries only its first screen; the browser then asks
 * /api/discovery for the complete feed. This holds that request until `gate`
 * opens, so the first screen can be measured on its own. `requested` settles
 * once the hydrated page has asked.
 */
async function holdCompleteEventFeed(page: Page, gate: Gate) {
  let markRequested!: () => void;
  const requested = new Promise<void>((resolve) => { markRequested = resolve; });
  await page.route(url => url.pathname === "/api/discovery" && url.searchParams.get("resource") === "events", async (route) => {
    markRequested();
    await gate.opened;
    // Next's test proxy, routed on the context, still adds its headers.
    await route.fallback();
  });
  return { requested };
}

/** The map, or its notice when the browser cannot draw it, once it has replaced its loading placeholder. */
const MAP_SHOWN = "main [data-slot=event-view-surface]:not([role=status]), main [data-slot=empty-state]";

/**
 * Answers every browser request for the complete event feed with an error, as an
 * outage would, until `recover` is called; counts the requests.
 */
async function failCompleteEventFeed(page: Page) {
  let attempts = 0;
  let failing = true;
  await page.route(url => url.pathname === "/api/discovery" && url.searchParams.get("resource") === "events", async (route) => {
    if (!failing) return route.fallback();
    attempts += 1;
    await route.fulfill({ status: 503, contentType: "application/json", body: JSON.stringify({ error: "Discovery is temporarily unavailable" }) });
  });
  return { attempts: () => attempts, recover: () => { failing = false; } };
}

/** Nothing is held back. */
function openGates(): Gates {
  const gates: Gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

/** `SKELETON_LAYOUT_CPU_THROTTLE=4` runs the page like a mid-range phone. */
async function throttleCpu(page: Page) {
  const rate = Number(process.env.SKELETON_LAYOUT_CPU_THROTTLE ?? 1);
  if (rate <= 1) return;
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate });
}

/** A mid-range phone on Lighthouse's BenchmarkIndex, where those reach from 125 to 800. */
const PHONE_SPEED = 570;

/**
 * Slows whatever machine runs the test to a phone's speed, and returns by how much. A fixed
 * slowdown left some of GitHub's machines 1.6 times as fast as others, so the same page
 * passed or failed by the machine it got (2027-01-01).
 */
async function slowToPhone(page: Page) {
  // Lighthouse's own two loops (`computeBenchmarkIndex`): written another way, they measure another speed.
  const speed = await page.evaluate(() => {
    const building = () => {
      const start = performance.now();
      let times = 0;
      while (performance.now() - start < 500) {
        let text = "";
        for (let i = 0; i < 10_000; i++) text += "a";
        if (text.length === 1) throw new Error("never happens, and keeps the work from being optimized away");
        times++;
      }
      return times / 10 / ((performance.now() - start) / 1000);
    };
    const copying = () => {
      const a: number[] = [];
      const b: number[] = [];
      for (let i = 0; i < 100_000; i++) a[i] = b[i] = i;
      const start = performance.now();
      let times = 0;
      while (times % 10 !== 0 || performance.now() - start < 500) {
        const from = times % 2 === 0 ? a : b;
        const to = times % 2 === 0 ? b : a;
        for (let i = 0; i < from.length; i++) to[i] = from[i]!;
        times++;
      }
      return times / 10 / ((performance.now() - start) / 1000);
    };
    return (building() + copying()) / 2;
  });
  const rate = Math.max(1, speed / PHONE_SPEED);
  const session = await page.context().newCDPSession(page);
  await session.send("Emulation.setCPUThrottlingRate", { rate });
  return rate;
}

/** Where the HTML pauses: right after the top bar's primary navigation. */
function insideTopBar(html: string) {
  const header = html.indexOf('data-slot="top-nav"');
  const navigationEnd = header < 0 ? -1 : html.indexOf("</nav>", header);
  if (navigationEnd < 0) throw new Error("The document has no top bar navigation to pause after");
  return navigationEnd + "</nav>".length;
}

/**
 * Where the HTML pauses: inside the club skeleton's second action button, after
 * its icon. The first paint must wait for the whole skeleton, so the server's
 * head has to hold the link that says so (React leaves out a Suspense
 * fallback's own head elements).
 */
function insideClubSkeletonActions(html: string) {
  const head = html.slice(0, html.indexOf("</head>"));
  if (!head.includes('<link rel="expect" href="#club-details-skeleton-end" blocking="render"/>')) {
    throw new Error("The club page's head does not hold its first paint for the skeleton");
  }
  const skeleton = html.indexOf('data-slot="club-details-loading"');
  const actions = skeleton < 0 ? -1 : html.indexOf('data-slot="page-header-actions"', skeleton);
  const secondButton = actions < 0 ? -1 : html.indexOf("<button", html.indexOf("</button>", actions));
  const icon = secondButton < 0 ? -1 : html.indexOf("</svg>", secondButton);
  if (icon < 0) throw new Error("The document has no club skeleton action to pause inside");
  return icon + "</svg>".length;
}

/**
 * Serves the next visit to `path` with a slow, parser-blocking script where
 * `pauseAt` says, so the browser may paint the page with what comes before it
 * half-parsed: the pause a slow CPU or network leaves there at random.
 */
async function pauseParsing(page: Page, path: string, nextWorker: { proxyPort: number }, pauseAt: (html: string) => number) {
  const pause = `${BASE}/__parser-pause.js`;
  await page.route(pause, async (route) => {
    await new Promise(resolve => setTimeout(resolve, 1500));
    await route.fulfill({ contentType: "text/javascript", body: "" });
  });
  await page.route(url => url.pathname === path, async (route) => {
    if (!route.request().isNavigationRequest()) return route.fallback();
    // Next's testmode adds these in its own route, which this one stands in for.
    const response = await route.fetch({ headers: {
      ...route.request().headers(),
      "next-test-proxy-port": String(nextWorker.proxyPort),
      "next-test-data": test.info().testId,
    } });
    const html = await response.text();
    const at = pauseAt(html);
    // The body goes back decoded, so the original encoding and length no longer apply.
    const headers = Object.fromEntries(Object.entries(response.headers())
      .filter(([name]) => !["content-encoding", "content-length", "transfer-encoding"].includes(name)));
    await route.fulfill({ status: response.status(), headers, body: `${html.slice(0, at)}<script src="${pause}"></script>${html.slice(at)}` });
  });
}

/**
 * A page whose title and canonical wait on its data (all five) sends its first
 * byte only once that data is in, so a crawler finds them in the head: opened
 * directly it paints its content at once, and its loading state shows on an
 * in-app navigation, from a link the reader follows.
 */
interface RouteSurface {
  name: string;
  /** The page the reader starts on. */
  from: string;
  /** The link they follow there. */
  link: string;
  /** Which API requests hold back the content (server and browser) once they follow it. */
  held: (path: string, url: URL) => boolean;
  /** Present once the loading state is on screen. */
  loading: string;
  /** Present once the real content has replaced it. */
  loaded: string;
}

const ROUTE_SURFACES: RouteSurface[] = [
  { name: "events-list", from: "/clubs", link: "a[href='/events']", held: path => path === "/events", loading: "[data-slot=discovery-loading]", loaded: "[data-event-card]" },
  { name: "clubs-list", from: "/positions", link: "a[href='/clubs']", held: path => path === "/clubs", loading: "[data-slot=discovery-loading]", loaded: "[data-club-card]" },
  { name: "positions-list", from: "/clubs", link: "a[href='/positions']", held: path => path === "/positions", loading: "[data-slot=discovery-loading]", loaded: "[data-slot=card-grid] article" },
  { name: "event-page", from: "/events", link: "main [data-event-card] a[href='/events/1']", held: path => path === "/events/1", loading: "[data-slot=event-details-loading]", loaded: "[data-slot=event-host]" },
  // Club 1, whose page the loading state is drawn for, from its event's badge on the events grid.
  { name: "club-page", from: "/events", link: "[data-event-card] a[data-slot=club-badge][href='/clubs/1']", held: path => path === "/clubs/1", loading: "[data-slot=club-details-loading]", loaded: "[data-slot=club-details]" },
];

for (const [viewportName, viewport] of Object.entries(VIEWPORTS)) {
  test.describe(`skeleton layout (${viewportName})`, () => {
    test.use({ viewport });

    for (const surface of ROUTE_SURFACES) {
      test(`${surface.name} keeps its layout when content replaces the loading state`, async ({ page, next }) => {
        const gates: Gates = { data: new Gate(), late: new Gate() };
        // The page the reader starts on loads in full; only the one they open waits.
        let following = false;
        await installMocks(page, next, gates, (path, url) => following && surface.held(path, url));
        await page.addInitScript(OBSERVE_SHIFTS);
        await page.goto(`${BASE}${surface.from}`);
        await page.locator(surface.link).first().waitFor({ state: "attached" });
        await settle(page);
        await throttleCpu(page);

        following = true;
        await page.evaluate((link) => document.querySelector<HTMLAnchorElement>(link)?.click(), surface.link);
        await page.locator(surface.loading).first().waitFor();
        // Shifts count from the loading state on: the move from the page before is the in-app navigation test's.
        const shownAt = await page.evaluate(() => performance.now());
        const name = `${surface.name}-${viewportName}`;
        const { cls, shifts, comparison } = await measureSwap(page, gates, surface.loaded, name, viewport.height, shownAt);
        await report(name, comparison, cls, shifts);
      });
    }

    test("club page waits for its events, then draws its header and events together", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      // The club itself is ready at once; only its events wait.
      await installMocks(page, next, gates, (path, url) => path === "/events" && url.searchParams.has("club_ids"));
      await throttleCpu(page);
      await page.addInitScript(OBSERVE_SHIFTS);

      await page.goto(`${BASE}/clubs/1`, { waitUntil: "commit" });
      await page.locator("[data-slot=club-details-loading]").first().waitFor();
      await settle(page);
      // Never the header over a screen of placeholder cards that then collapse to the club's real count.
      await expect(page.locator("[data-slot=club-details]")).toBeHidden();
      const name = `club-page-events-${viewportName}`;
      const { cls, shifts, comparison } = await measureSwap(page, gates, "[data-slot=club-details] [data-event-card]", name, viewport.height);
      await report(name, comparison, cls, shifts);
      // The first screen's logos load with the page instead of popping in after it.
      await expect(page.locator("img[src*='wat2do-logo-nav']").first()).toHaveAttribute("loading", "eager");
      await expect(page.locator("[data-slot=club-details] [data-slot=page-header] [data-slot=avatar-stack] img")).toHaveAttribute("loading", "eager");
      await expect(page.locator("[data-slot=club-details] [data-event-card] [data-slot=avatar-stack] img").first()).toHaveAttribute("loading", "eager");
      // A first-row poster that has arrived appears with the page, never as a placeholder first.
      await expect(page.locator("[data-slot=club-details] [data-event-card] [data-slot=event-image-face] img").first()).toHaveAttribute("decoding", "sync");
    });

    test("a kept events map keeps its layout when the complete feed replaces the first screen", async ({ page, next }) => {
      test.slow();
      const gates: Gates = { data: new Gate(), late: new Gate() };
      // The server reads the feed at once; only the browser's request for all of it waits.
      await installMocks(page, next, gates, () => false);
      const completeFeed = await holdCompleteEventFeed(page, gates.data);
      // A reader who picked the map on an earlier visit: the page opens on it, not the grid.
      await page.addInitScript(([key, kept]) => localStorage.setItem(key, kept), [STORAGE_KEYS.EVENT_FILTERS, JSON.stringify({ uwaterloo: { view: "map" } })] as const);
      await throttleCpu(page);
      await page.addInitScript(OBSERVE_SHIFTS);

      await page.goto(`${BASE}/events`, { waitUntil: "commit" });
      // The first screen: the map waits for every event, and already lists its first ones as text.
      await page.locator("main [data-slot=map-event-list] li").first().waitFor({ state: "attached" });
      await expect(page.getByRole("combobox", { name: "Event view" })).toHaveText("Map");
      // Streaming can leave a hidden copy of the server's placeholder in the DOM for a moment; only the shown one counts.
      await expect(page.locator("main [data-slot=event-view-surface][role=status]:visible")).toBeVisible();
      await completeFeed.requested;
      // The server drew the default grid, hidden until the kept map replaced it; shifts count from the map's placeholder on.
      const since = await page.evaluate(() => performance.now());
      const name = `events-map-first-screen-${viewportName}`;
      const { cls, shifts, comparison } = await measureSwap(page, gates, MAP_SHOWN, name, viewport.height, since);
      await report(name, comparison, cls, shifts);
      // Every event, once they have all arrived.
      await expect(page.locator("main [data-slot=map-event-list] li")).toHaveCount(EVENTS.length);
    });

    test("events list keeps its layout when the complete feed replaces the server's first screen", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      // The server reads the feed at once; only the browser's request for all of it waits.
      await installMocks(page, next, gates, () => false);
      const completeFeed = await holdCompleteEventFeed(page, gates.data);
      await throttleCpu(page);
      await page.addInitScript(OBSERVE_SHIFTS);

      await page.goto(`${BASE}/events`, { waitUntil: "commit" });
      // The server's first screen: the grid's first cards (the page opens on the grid).
      await page.locator("main [data-event-card]").first().waitFor();
      await expect(page.getByRole("combobox", { name: "Event view" })).toHaveText("Grid");
      await completeFeed.requested;
      const name = `events-first-screen-${viewportName}`;
      const { cls, shifts, comparison } = await measureSwap(page, gates, "main [data-event-card]", name, viewport.height);
      await report(name, comparison, cls, shifts);
    });

    test("a search made before the complete feed arrives waits for it, then searches every event", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      gates.late.open();
      await installMocks(page, next, gates, () => false);
      const completeFeed = await holdCompleteEventFeed(page, gates.data);
      await page.addInitScript(OBSERVE_SHIFTS);
      await page.goto(`${BASE}/events`);
      await completeFeed.requested;
      // The events page opens on its grid.
      await expect(page.getByRole("combobox", { name: "Event view" })).toHaveText("Grid");
      await page.locator("main [data-event-card]").first().waitFor();
      await settle(page);
      const header = await landmarks(page, "[data-slot=page-header]");

      // Seven events are Varsity games, and only one of them is on the first screen.
      const search = page.locator("[data-search-input]");
      await search.fill("Varsity");
      await search.press("Enter");
      // The first screen cannot answer a search, so the results wait for the feed and say so.
      await expect(page.locator("[data-skeleton-key=count-heading]")).toHaveAttribute("aria-busy", "true");
      await expect(page.locator("main [aria-busy=true]").first()).toBeVisible();
      await expect(page.locator("main [data-event-card]")).toHaveCount(0);
      await settle(page);
      const waiting = compare(header, await landmarks(page, "[data-slot=page-header]"), viewport.height);
      expect(waiting.mismatched, "the header holds still while the search waits").toEqual([]);
      expect([...waiting.loadingOnly, ...waiting.loadedOnly]).toEqual([]);
      expect((await shiftsSince(page)).cls, "waiting for the feed moves nothing").toBe(0);

      gates.data.open();
      await expect(page.locator("main [data-event-card]")).toHaveCount(7);
      await expect(page.locator("[data-skeleton-key=count-heading]")).toHaveText(/^7 /);
    });

    test("events list keeps its first screen in place when the complete feed fails, and offers to try again", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      gates.late.open();
      await installMocks(page, next, gates, () => false);
      const completeFeed = await failCompleteEventFeed(page);
      await page.addInitScript(OBSERVE_SHIFTS);
      await page.goto(`${BASE}/events`);
      await page.locator("main [data-event-card]").first().waitFor();
      // The row still waiting for the rest of the list is where the notice will appear.
      await page.locator("[data-testid=event-list-sentinel]").scrollIntoViewIfNeeded();
      await settle(page);
      const waiting = await landmarks(page);

      // The first read and each retry (about 1, 2 and 4 seconds apart) fail before the page says so.
      const notice = page.locator("main [data-slot=load-failure-notice]");
      await expect(notice).toBeVisible({ timeout: 20_000 });
      expect(completeFeed.attempts()).toBe(4);
      await expect(page.locator("[data-slot=empty-state]")).toHaveCount(0);
      await expect(page.locator("main [data-event-card]")).toHaveCount(16);
      await settle(page);
      const name = `events-feed-failed-${viewportName}`;
      const { cls, shifts } = await shiftsSince(page);
      await report(name, compare(waiting, await landmarks(page), viewport.height), cls, shifts);

      // The header still works: a search waits in its loading state, under the same notice.
      const search = page.locator("[data-search-input]");
      await search.fill("Varsity");
      await search.press("Enter");
      await expect(page.locator("main [data-event-card]")).toHaveCount(0);
      await expect(page.locator("main [data-event-card-skeleton]").first()).toBeVisible();
      await expect(notice).toBeVisible();

      // Try again reads the feed again, and the search runs on all of it.
      completeFeed.recover();
      await notice.getByRole("button").click();
      await expect(page.locator("main [data-event-card]")).toHaveCount(7);
      await expect(notice).toHaveCount(0);
      await expect(page.locator("[data-skeleton-key=count-heading]")).toHaveText(/^7 /);
    });

    test("an in-app navigation keeps its layout when the next page replaces its loading state", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      await installMocks(page, next, gates, path => path === "/clubs");
      await page.addInitScript(OBSERVE_SHIFTS);
      await page.goto(`${BASE}/positions`);
      await page.locator("[data-slot=card-grid] article").first().waitFor();
      await settle(page);

      // A script's click is not user input, so shifts after it still count.
      const navigatedAt = await page.evaluate(() => {
        document.querySelector<HTMLAnchorElement>("a[href='/clubs']")?.click();
        return performance.now();
      });
      await page.locator("[data-slot=discovery-loading]").waitFor();
      const name = `client-navigation-${viewportName}`;
      const { cls, shifts, comparison } = await measureSwap(page, gates, "[data-club-card]", name, viewport.height, navigatedAt);
      await report(name, comparison, cls, shifts);
    });

    test("a club page opened from an event's club badge draws its skeleton at once, never a blank page", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      await installMocks(page, next, gates, path => path === "/clubs/1");
      // The club page's code arrives late, as it does on a phone that has never opened one:
      // code asked for once the cards show is held until the badge is clicked, then lands 500 ms later.
      let slowCode = false;
      let badgeClicked = () => {};
      const clicked = new Promise<void>(resolve => { badgeClicked = resolve; });
      const lateCode = { requested: 0, pending: 0 };
      await page.route("**/_next/static/chunks/**", async (route) => {
        if (!slowCode) return route.continue();
        lateCode.requested += 1;
        lateCode.pending += 1;
        await clicked;
        await new Promise(resolve => setTimeout(resolve, 500));
        await route.continue();
        lateCode.pending -= 1;
      });
      // The page asks for its complete feed once it has hydrated.
      const hydrated = page.waitForRequest(request => new URL(request.url()).pathname === "/api/discovery");
      await page.goto(`${BASE}/events`);
      // The events page opens on its grid, whose first cards come with the server's HTML. The code is held from the
      // hydrated page on, since the badge's prefetch can ask for it while the cards settle (12-09 and 12-10 flakes: it
      // had landed before the click, so none arrived late).
      await hydrated;
      slowCode = true;
      await page.locator("main [data-event-card]").first().waitFor();
      await settle(page);

      // What the page under the top bar shows, each time it changes, frame by frame.
      await page.evaluate(() => {
        const seen: string[] = [];
        (window as unknown as { contentStates: string[] }).contentStates = seen;
        const watch = () => {
          const area = document.querySelector("[data-slot=page-content]");
          const state = area?.querySelector("[data-slot=club-details]") ? "club"
            : area?.querySelector("[data-slot=club-details-loading]") ? "skeleton"
              : area?.querySelector("[data-event-card]") ? "events"
                : "blank";
          if (seen.at(-1) !== state) seen.push(state);
          if (state !== "club") requestAnimationFrame(watch);
        };
        watch();
      });
      await page.locator("[data-event-card] a[data-slot=club-badge][href='/clubs/1']").first().click();
      badgeClicked();
      await page.locator("[data-slot=club-details-loading]").first().waitFor();
      // The page's late code lands while its data is still held.
      await expect.poll(() => lateCode.requested > 0 && lateCode.pending === 0).toBe(true);
      gates.data.open();
      gates.late.open();
      await page.locator("[data-slot=club-details]").waitFor();
      expect(await page.evaluate(() => (window as unknown as { contentStates: string[] }).contentStates)).toEqual(["events", "skeleton", "club"]);
    });

    test("event drawer keeps its layout when the event's details arrive", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      await installMocks(page, next, gates, (path) => path === "/events/1");
      await page.addInitScript(OBSERVE_SHIFTS);
      gates.late.open();
      // The drawer's arrows step through the complete feed, which the page loads after its first screen.
      const completeFeed = page.waitForResponse(response => new URL(response.url()).pathname === "/api/discovery");
      await page.goto(`${BASE}/events`);
      await completeFeed;
      await page.locator("main [data-event-card]").first().waitFor();
      await settle(page);

      const openedAt = await page.evaluate(() => {
        // Cards open on mouse down with a mouse and on click with touch; send both, untrusted, like a script would.
        const card = document.querySelector<HTMLElement>("main [data-event-card][data-event-id='1']");
        card?.dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, button: 0 }));
        card?.click();
        return performance.now();
      });
      await page.locator("[data-slot=drawer-body]").waitFor();
      await settle(page);
      const loadingBoxes = await landmarks(page, "[role=dialog]");

      gates.data.open();
      await expect(page.locator("[role=dialog]")).toContainText("Bring your student card");
      await settle(page);
      const loadedBoxes = await landmarks(page, "[role=dialog]");

      const { cls, shifts } = await shiftsSince(page, openedAt);
      await report(`event-drawer-${viewportName}`, compare(loadingBoxes, loadedBoxes, viewport.height), cls, shifts);
    });

    test("club panel event page keeps its header from the server's HTML until its tickets load", async ({ page, next }) => {
      const gates: Gates = { data: new Gate(), late: new Gate() };
      gates.late.open();
      // Signed in as the club's executive. The event and its tickets wait; it has none, so the
      // page ends on its empty state (tickets are set up in the event's own form).
      // Its title is one line wide: a title's wrapping is the one thing no placeholder can know.
      await installMocks(
        page, next, gates,
        path => path === "/events/1" || path === "/events/1/ticketing",
        { visitor: EXECUTIVE, firstEvent: { title: "Open Mic Night" } },
      );
      await cacheSignIn(page, EXECUTIVE);
      await throttleCpu(page);
      await page.addInitScript(OBSERVE_SHIFTS);

      await page.goto(`${BASE}/club-panel/events/1`, { waitUntil: "commit" });
      // The server's HTML already draws the page's header, before the session is restored.
      await page.locator("[data-slot=page-header-title] [data-slot=skeleton-line]").first().waitFor();
      const name = `club-panel-event-${viewportName}`;
      const { cls, shifts, comparison } = await measureSwap(page, gates, "[data-slot=empty-state]", name, viewport.height);
      await report(name, comparison, cls, shifts);
    });

    for (const [who, visitor] of [["a returning visitor", OTHER_CLUBS_EXECUTIVE], ["an admin", ADMIN]] as const) {
      test(`event page draws ${who} signed in from its first frame`, async ({ page, next }) => {
        const gates: Gates = { data: new Gate(), late: new Gate() };
        // The server sends the page with its content; the visitor's session is confirmed only after it paints.
        await installMocks(page, next, gates, path => path === "/auth/refresh", { visitor });
        await cacheSignIn(page, visitor);
        await throttleCpu(page);
        await page.addInitScript(OBSERVE_SHIFTS);

        await page.goto(`${BASE}/events/1`, { waitUntil: "commit" });
        await page.locator("[data-slot=event-host]").first().waitFor();
        const name = `event-page-${visitor.role === "admin" ? "admin" : "signed-in"}-${viewportName}`;
        const { cls, shifts, comparison } = await measureSwap(page, gates, "[data-slot=event-host]", name, viewport.height);
        await report(name, comparison, cls, shifts);
        // The Notify me card is the visitor's own, not the signed-out email form.
        await expect(page.getByTestId("event-registration-auth")).toBeHidden();
      });
    }

    test("the top bar never paints half-parsed when the page's HTML pauses inside it", async ({ page, next, _nextWorker }) => {
      await installMocks(page, next, openGates(), () => false);
      await pauseParsing(page, "/clubs", _nextWorker, insideTopBar);
      await page.addInitScript(OBSERVE_SHIFTS);
      await page.goto(`${BASE}/clubs`);
      await page.locator("[data-club-card]").first().waitFor();
      await settle(page);
      const { cls, shifts } = await shiftsSince(page);
      await report(`top-bar-parse-pause-${viewportName}`, compare({}, {}, viewport.height), cls, shifts);
    });

    test("a club page's skeleton never paints half-parsed when the page's HTML pauses inside it", async ({ page, next, _nextWorker }) => {
      // The paused HTML is read whole before it is served, so nothing is held back.
      await installMocks(page, next, openGates(), () => false);
      await pauseParsing(page, "/clubs/1", _nextWorker, insideClubSkeletonActions);
      await page.addInitScript(OBSERVE_SHIFTS);
      await page.goto(`${BASE}/clubs/1`);
      await page.locator("[data-slot=club-details]").waitFor();
      await settle(page);
      const { cls, shifts } = await shiftsSince(page);
      await report(`club-skeleton-parse-pause-${viewportName}`, compare({}, {}, viewport.height), cls, shifts);
    });

    test("the back-to-top corner keeps its place however the text around it measures", async ({ page, next }) => {
      await installMocks(page, next, openGates(), () => false);
      await page.goto(`${BASE}/clubs`);
      await page.locator("[data-club-card]").first().waitFor();
      await settle(page);
      const corner = page.getByRole("button", { name: "Back to top", exact: true });
      const before = await corner.boundingBox();
      // The font swapping in, or the reader's text settings, change the line height
      // the page inherits. Exaggerate that change: the corner is pinned to the
      // bottom of the screen and must not move with it.
      await page.evaluate(() => { document.body.style.lineHeight = "3"; });
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      expect(await corner.boundingBox()).toEqual(before);
    });
  });
}

/** A wide window, where eight cards stand in a row. */
const WIDE_DESKTOP = { width: 1920, height: 1080 };
/** A fast scroll, held without a pause: several screens each second. */
const SCROLL_PX_PER_SECOND = 3000;

interface LongList {
  path: string;
  card: string;
  /** The loading cards that close the list until all of it is mounted. */
  placeholder: string;
  total: number;
  /** The server sends only the first screen, and the page then asks for the whole list. */
  asksForRest: boolean;
}

const LONG_LISTS: LongList[] = [
  { path: "/clubs", card: "[data-club-card]", placeholder: "[data-testid=club-list-sentinel]", total: MANY_CLUBS.length, asksForRest: false },
  { path: "/events", card: "main [data-event-card]", placeholder: "[data-testid=event-list-sentinel]", total: EVENTS.length, asksForRest: true },
];

/** Scrolls down for as long as the list still ends in loading cards, and adds up how long they were on screen. */
async function scrollWhileLoading(page: Page, list: LongList) {
  return page.evaluate(async ({ placeholder, speed }) => {
    const scroller = document.querySelector<HTMLElement>(".main-content-grid")!;
    const nextFrame = () => new Promise<number>(resolve => requestAnimationFrame(resolve));
    const started = await nextFrame();
    let last = started;
    let placeholderMs = 0;
    while (last - started < 20_000) {
      const now = await nextFrame();
      scroller.scrollTop += speed * (now - last) / 1000;
      const box = document.querySelector(placeholder)?.getBoundingClientRect();
      if (!box) break;
      if (box.top < innerHeight && box.bottom > 0) placeholderMs += now - last;
      last = now;
    }
    return { scrollMs: Math.round(last - started), placeholderMs: Math.round(placeholderMs) };
  }, { placeholder: list.placeholder, speed: SCROLL_PX_PER_SECOND });
}

for (const list of LONG_LISTS) {
  test.describe(`a long list (${list.path})`, () => {
    for (const [viewportName, viewport] of Object.entries({ wide: WIDE_DESKTOP, mobile: VIEWPORTS.mobile })) {
      test(`a reader who scrolls it never reaches its loading cards (${viewportName})`, async ({ page, next }) => {
        await page.setViewportSize(viewport);
        await installMocks(page, next, openGates(), () => false, { clubs: MANY_CLUBS });
        // A phone's processor on a phone's screen; a wide window belongs to a computer.
        const slowdown = viewport === VIEWPORTS.mobile ? await slowToPhone(page) : 1;
        await page.addInitScript(OBSERVE_SHIFTS);
        const wholeList = list.asksForRest ? page.waitForResponse(response => new URL(response.url()).pathname === "/api/discovery") : null;
        await page.goto(`${BASE}${list.path}`);
        const cards = page.locator(list.card);
        await cards.first().waitFor();
        // The ones on screen: streaming can leave a hidden copy of the server's cards in the DOM for a moment.
        const firstCards = await page.locator(`${list.card}:visible`).elementHandles();
        // From the first moment the list can answer a scroll: React has taken over its loading cards.
        await page.waitForFunction((placeholder) => {
          const loadingCards = document.querySelector(placeholder);
          return !loadingCards || Object.keys(loadingCards).some(key => key.startsWith("__reactProps"));
        }, list.placeholder);
        await wholeList;

        const mountedAtStart = await cards.count();
        const { scrollMs, placeholderMs } = await scrollWhileLoading(page, list);
        const { cls } = await shiftsSince(page);
        const longestTaskMs = await page.evaluate(() => new Promise<number>((resolve) => {
          const observer = new PerformanceObserver(entries => resolve(Math.round(Math.max(...entries.getEntries().map(entry => entry.duration)))));
          observer.observe({ type: "longtask", buffered: true });
          setTimeout(() => resolve(0), 500);
        }));
        console.log(`[long-list] ${list.path} ${viewportName}: ${firstCards.length} cards at first, ${mountedAtStart} when scrolling began, ${await cards.count()} at the end; `
          + `loading cards on screen ${placeholderMs} of ${scrollMs} ms, CLS ${cls.toFixed(4)}, longest task ${longestTaskMs} ms, machine slowed ${slowdown.toFixed(1)} times`);

        expect(placeholderMs, "time the loading cards were on screen while scrolling").toBe(0);
        await expect(cards).toHaveCount(list.total);
        expect(cls, "mounting the rest moves nothing").toBe(0);
        // The first cards on screen were never drawn again.
        expect(await Promise.all(firstCards.map(card => card.evaluate(node => node.isConnected)))).not.toContain(false);
      });
    }

    test("the End key lands on its last card", async ({ page, next }) => {
      await page.setViewportSize(WIDE_DESKTOP);
      await installMocks(page, next, openGates(), () => false, { clubs: MANY_CLUBS });
      await page.goto(`${BASE}${list.path}`);
      const cards = page.locator(list.card);
      // The whole list is there before the reader has scrolled at all.
      await expect(cards).toHaveCount(list.total, { timeout: 10_000 });
      await cards.first().focus();
      await page.keyboard.press("End");
      await expect(cards.last()).toBeInViewport();
      await expect(page.locator(list.placeholder)).toHaveCount(0);
    });
  });
}

for (const [viewportName, viewport] of Object.entries({ wide: WIDE_DESKTOP, mobile: VIEWPORTS.mobile })) {
  test(`a club card the browser skips off screen holds the height of one it draws (${viewportName})`, async ({ page, next }) => {
    await page.setViewportSize(viewport);
    await installMocks(page, next, openGates(), () => false, { clubs: MANY_CLUBS });
    await page.goto(`${BASE}/clubs`);
    await expect(page.locator("[data-club-card]")).toHaveCount(MANY_CLUBS.length, { timeout: 10_000 });
    await settle(page);
    // Any other height would move the scrollbar, and the page, as the reader goes.
    const heights = await page.locator("[data-slot=card-grid] > [role=listitem]").evaluateAll(cells => [...new Set(cells.map(cell => cell.getBoundingClientRect().height))]);
    expect(heights).toHaveLength(1);
  });
}

test("a card title cut to two lines shows nothing of its third", async ({ page, next }) => {
  await page.setViewportSize(VIEWPORTS.mobile);
  await installMocks(page, next, openGates(), () => false);
  await page.goto(`${BASE}/events`);
  const title = page.locator("main [data-slot=event-card-content] h3:visible").first();
  await title.waitFor();
  await settle(page);
  const { box, text, line, letters } = await title.evaluate((heading) => {
    (heading.querySelector("a") ?? heading).textContent = "Les Chroniques: une soirée gypsy jazz À L'ÉCOLE ".repeat(4);
    const style = getComputedStyle(heading);
    const canvas = document.createElement("canvas").getContext("2d")!;
    // Measured large: at a title's own size Chrome rounds a letter's edges out to whole pixels.
    canvas.font = `${style.fontWeight} 1000px ${style.fontFamily}`;
    const { actualBoundingBoxAscent, actualBoundingBoxDescent } = canvas.measureText("ÀÉgp");
    return {
      box: heading.clientHeight, text: heading.scrollHeight, line: parseFloat(style.lineHeight),
      letters: (actualBoundingBoxAscent + actualBoundingBoxDescent) / 1000 * parseFloat(style.fontSize),
    };
  });
  expect(text, "the title is longer than two lines").toBeGreaterThan(box);
  // The third line starts where the box ends, and no letter reaches out of its own line.
  expect(box).toBe(2 * line);
  expect(letters).toBeLessThanOrEqual(line);
});
