// Measures production page loads in GitHub's runner, so no browser runs on the
// Mac. Diagnostic only (branch diag-perf); never merged.
//
// For every load it records, frame by frame, when the route's loading skeleton
// and the real content are on screen, plus paint, layout-shift, long-task and
// resource timings. Scenarios run RUNS times each; summary.json keeps medians.
import { chromium } from "playwright";
import { mkdir, writeFile } from "node:fs/promises";

const OUT = process.env.OUT ?? "perf";
const RUNS = Number(process.env.RUNS ?? 5);
const BASE = process.env.BASE ?? "https://uwaterloo.wat2do.io";
// A/B mode: "name=url,name=url" runs every load once per variant, interleaved,
// so both variants share the machine and the moment.
const VARIANTS = (process.env.BASES ?? `prod=${BASE}`).split(",").map((pair) => {
  const [name, url] = pair.split("=");
  return { name, url };
});
const CLUB = process.env.CLUB_PATH ?? "/clubs/7004";
const SMALL_CLUB = process.env.SMALL_CLUB_PATH ?? "/clubs/11126";

const DESKTOP = {
  name: "desktop",
  cpu: 1,
  network: null,
  options: { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 },
};
// A mid-range phone on good 4G.
const PHONE = {
  name: "phone",
  cpu: 4,
  network: { offline: false, latency: 40, downloadThroughput: (12 * 1024 * 1024) / 8, uploadThroughput: (4 * 1024 * 1024) / 8 },
  options: {
    viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true,
    userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
  },
};

const unique = () => `perf=${Date.now()}${Math.random().toString(36).slice(2, 7)}`;
const withQuery = (path, query) => `${path}${path.includes("?") ? "&" : "?"}${query}`;

// kind: which content ends the loading state. cache: "hit" warms the URL first,
// "miss" adds a query string CloudFront has never seen.
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const PROFILE = process.env.PROFILE === "1";
const ALL_SCENARIOS = [
  { name: "events-hit", kind: "events", path: "/events", cache: "hit" },
  { name: "events-miss", kind: "events", path: "/events", cache: "miss" },
  { name: "club-hit", kind: "club", path: CLUB, cache: "hit" },
  { name: "club-miss", kind: "club", path: CLUB, cache: "miss" },
  { name: "small-club-miss", kind: "club", path: SMALL_CLUB, cache: "miss" },
  { name: "small-club-hit", kind: "club", path: SMALL_CLUB, cache: "hit" },
  { name: "nav-events-to-club", kind: "nav", path: "/events", cache: "hit" },
];
const SCENARIOS = ALL_SCENARIOS.filter((scenario) => !ONLY || ONLY.has(scenario.name));

const OBSERVE = () => {
  const s = { transitions: [], shifts: [], longTasks: [], lcp: [], paints: [], reveals: [], firstFrame: null };
  window.__perf = s;
  let reveal;
  Object.defineProperty(window, "$RV", {
    configurable: true,
    get: () => reveal,
    set: (fn) => {
      reveal = function (batch) {
        s.reveals.push({ t: Math.round(performance.now()), n: batch.length / 2 });
        return fn.apply(this, arguments);
      };
    },
  });
  requestAnimationFrame(() => { s.firstFrame = Math.round(performance.now()); });
  // Cheap per-frame probes (a few querySelector calls): a full scan of every card
  // each frame cost a throttled phone about a second of main thread.
  // Streamed content waits in a hidden div until React reveals it, so "shown"
  // is "in the page outside any hidden ancestor" (checkVisibility forced a
  // style recalc every frame). Every other frame is enough at these timescales.
  const shown = (selector) => {
    const el = document.querySelector(selector);
    return Boolean(el && !el.closest("[hidden]"));
  };
  let previous = "";
  let frame = 0;
  const tick = () => {
    frame += 1;
    if (frame % 2 === 1) {
      if (performance.now() < 30000) requestAnimationFrame(tick);
      return;
    }
    const state = {
      skeleton: shown('[data-slot="discovery-loading"]') || shown('[data-slot="club-details-loading"]'),
      events: shown("[data-event-card]"),
      club: shown('[data-slot="club-details"]'),
      // The events page's map (3D campus or flat map) once it has replaced its placeholder.
      map: shown('main [data-slot="event-view-surface"]:not([role="status"])'),
    };
    const key = `${+state.skeleton}${+state.events}${+state.club}${+state.map}`;
    if (key !== previous) {
      s.transitions.push({ t: Math.round(performance.now()), ...state });
      previous = key;
    }
    if (performance.now() < 30000) requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
  const describe = (node) => {
    if (!(node instanceof Element)) return node ? node.nodeName : "null";
    const key = node.getAttribute("data-skeleton-key") ?? node.getAttribute("data-slot");
    const classes = typeof node.className === "string" ? node.className.split(/\s+/).slice(0, 4).join(".") : "";
    return `${node.tagName.toLowerCase()}${key ? `[${key}]` : ""}${classes ? `.${classes}` : ""}`;
  };
  const watch = (type, onEntries) => {
    try { new PerformanceObserver((list) => onEntries(list.getEntries())).observe({ type, buffered: true }); } catch { /* not in this engine */ }
  };
  watch("layout-shift", (entries) => {
    for (const e of entries) {
      s.shifts.push({ t: Math.round(e.startTime), value: e.value, input: e.hadRecentInput,
        sources: e.sources.slice(0, 3).map((x) => describe(x.node)) });
    }
  });
  watch("longtask", (entries) => { for (const e of entries) s.longTasks.push({ t: Math.round(e.startTime), d: Math.round(e.duration) }); });
  watch("largest-contentful-paint", (entries) => { for (const e of entries) s.lcp.push({ t: Math.round(e.startTime), node: describe(e.element), size: e.size }); });
  s.loafs = [];
  watch("long-animation-frame", (entries) => {
    for (const e of entries) {
      if (e.duration < 50) continue;
      s.loafs.push({ t: Math.round(e.startTime), d: Math.round(e.duration), block: Math.round(e.blockingDuration ?? 0),
        style: Math.round(e.styleAndLayoutStart ? e.startTime + e.duration - e.styleAndLayoutStart : 0),
        scripts: (e.scripts ?? []).filter((x) => x.duration >= 10).map((x) => ({ d: Math.round(x.duration), inv: x.invoker?.slice(0, 60), src: (x.sourceURL ?? "").split("/").pop(), fn: x.sourceFunctionName, pos: x.sourceCharPosition, layout: Math.round(x.forcedStyleAndLayoutDuration ?? 0) })) });
    }
  });
  watch("paint", (entries) => { for (const e of entries) s.paints.push({ name: e.name, t: Math.round(e.startTime) }); });
};

const median = (values) => {
  const sorted = values.filter((v) => typeof v === "number" && Number.isFinite(v)).sort((a, b) => a - b);
  if (sorted.length === 0) return null;
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[mid] : Math.round((sorted[mid - 1] + sorted[mid]) / 2);
};

async function warm(url) {
  for (let i = 0; i < 2; i += 1) {
    await fetch(url, { headers: { "accept-encoding": "br" } }).then((r) => r.arrayBuffer()).catch(() => {});
  }
}

/** What the page recorded, measured from `since` (navigation start, or a click). */
function analyse(observed, resources, kind, since) {
  const after = (list) => list.filter((x) => x.t >= since);
  const transitions = after(observed.transitions);
  const contentKey = kind === "events" ? "events" : "club";
  const firstSkeleton = transitions.find((x) => x.skeleton)?.t ?? null;
  const content = transitions.find((x) => x[contentKey] && !x.skeleton)?.t ?? null;
  const mapShown = transitions.find((x) => x.map)?.t ?? null;
  const fcp = observed.paints.find((p) => p.name === "first-contentful-paint")?.t ?? null;
  const shifts = after(observed.shifts).filter((x) => !x.input);
  const longTasks = after(observed.longTasks);
  const scripts = resources.filter((r) => r.type === "script" && r.start >= since);
  return {
    firstSkeleton: firstSkeleton === null ? null : firstSkeleton - since,
    content: content === null ? null : content - since,
    map: mapShown === null ? null : mapShown - since,
    skeletonMs: content === null ? null : firstSkeleton === null ? 0 : content - firstSkeleton,
    blankMs: since === 0 && fcp !== null && content !== null ? Math.max(0, (firstSkeleton ?? content) - fcp) : null,
    fcp: since === 0 ? fcp : null,
    lcp: since === 0 ? (observed.lcp.at(-1)?.t ?? null) : null,
    cls: Math.round(shifts.reduce((sum, x) => sum + x.value, 0) * 10000) / 10000,
    longTaskMs: longTasks.reduce((sum, x) => sum + x.d, 0),
    tbt: longTasks.reduce((sum, x) => sum + Math.max(0, x.d - 50), 0),
    longTaskCount: longTasks.length,
    jsKB: Math.round(scripts.reduce((sum, r) => sum + r.encoded, 0) / 1024),
    reveals: after(observed.reveals).map((r) => r.t - since),
    longTasks: longTasks.map((x) => ({ t: x.t - since, d: x.d })),
    loafs: (observed.loafs ?? []).filter((x) => x.t >= since).map((x) => ({ ...x, t: x.t - since })),
    transitions: transitions.map((x) => ({ ...x, t: x.t - since })),
    shifts: shifts.map((x) => ({ ...x, t: x.t - since })),
  };
}

const browser = await chromium.launch();
await mkdir(OUT, { recursive: true });
const results = [];
const DEVICES = (process.env.DEVICES ?? "desktop,phone").split(",");
for (const device of [DESKTOP, PHONE].filter((d) => DEVICES.includes(d.name))) {
  for (const scenario of SCENARIOS) {
    for (let run = 0; run < RUNS; run += 1) for (const variant of VARIANTS) {
      const base = variant.url;
      const path = scenario.cache === "miss" ? withQuery(scenario.path, unique()) : scenario.path;
      const url = `${base}${path}`;
      if (scenario.cache === "hit") await warm(url);
      const context = await browser.newContext(device.options);
      const page = await context.newPage();
      await page.addInitScript(OBSERVE);
      const cdp = await context.newCDPSession(page);
      if (device.cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: device.cpu });
      if (device.network) {
        await cdp.send("Network.enable");
        await cdp.send("Network.emulateNetworkConditions", device.network);
      }
      if (process.env.BLOCK_ANALYTICS === "1") {
        // Local A/B builds talk to the production API: send it no analytics.
        await cdp.send("Network.enable");
        await cdp.send("Network.setBlockedURLs", { urls: ["*/api/interactions/*", "*/api/discovery-queries/*", "*google-analytics.com*", "*googletagmanager.com*"] });
      }
      const requests = [];
      page.on("response", (response) => {
        const request = response.request();
        const type = request.resourceType();
        if (type === "document" || type === "fetch" || /_rsc=|\/api\//.test(request.url())) {
          const timing = request.timing();
          requests.push({ url: request.url().replace(base, "").slice(0, 140), type, status: response.status(),
            cache: response.headers()["x-cache"] ?? null, start: Math.round(timing.startTime), ttfb: Math.round(timing.responseStart), end: Math.round(timing.responseEnd) });
        }
      });
      const errors = [];
      page.on("pageerror", (error) => errors.push(String(error).slice(0, 200)));
      const record = { variant: variant.name, device: device.name, scenario: scenario.name, run, url: path };
      const profiling = PROFILE && run === 0;
      if (profiling) {
        await cdp.send("Profiler.enable");
        await cdp.send("Profiler.setSamplingInterval", { interval: 250 });
        if (!scenario.kind.startsWith("nav")) await cdp.send("Profiler.start");
      }
      try {
        await page.goto(url, { waitUntil: "load", timeout: 30000 });
        const firstContent = scenario.kind === "events" || scenario.kind === "nav" ? 'a[href^="/events/"]' : '[data-slot="club-details"]';
        await page.locator(firstContent).first().waitFor({ state: "visible", timeout: 20000 });
        await page.waitForTimeout(scenario.kind.startsWith("nav") ? 4000 : 2500);
        // The map view draws once every event and its code are in: give it the time a phone needs.
        if (scenario.kind === "events" && await page.locator('main [data-slot="map-event-list"]').count()) await page.locator('main [data-slot="event-view-surface"]:not([role="status"])').first().waitFor({ state: "visible", timeout: 12000 }).catch(() => {});
        let since = 0;
        let kind = scenario.kind;
        if (scenario.kind === "nav") {
          // Press a club badge on the events page, as a reader does.
          const badge = page.locator('a[data-slot="club-badge"][href^="/clubs/"]').first();
          await badge.scrollIntoViewIfNeeded();
          await page.waitForTimeout(500);
          record.clicked = await badge.getAttribute("href");
          if (profiling) await cdp.send("Profiler.start");
          since = await page.evaluate(() => Math.round(performance.now()));
          await badge.click();
          await page.locator('[data-slot="club-details"]').first().waitFor({ state: "visible", timeout: 20000 });
          await page.waitForTimeout(2500);
          kind = "club";
        } else if (scenario.kind === "nav-back") {
          // From a club page, press an event card's club badge for another club, or the back link to all clubs.
          const back = page.locator('a[href="/clubs"]').first();
          since = await page.evaluate(() => Math.round(performance.now()));
          await back.click();
          await page.waitForURL(/\/clubs\/?$/, { timeout: 20000 });
          await page.locator('a[href^="/clubs/"]').first().waitFor({ state: "visible", timeout: 20000 });
          await page.waitForTimeout(2500);
          kind = "clubs";
        }
        if (profiling) {
          const { profile } = await cdp.send("Profiler.stop");
          await writeFile(`${OUT}/${variant.name}-${device.name}-${scenario.name}.cpuprofile`, JSON.stringify(profile));
        }
        const observed = await page.evaluate(() => window.__perf);
        const resources = await page.evaluate(() => performance.getEntriesByType("resource").map((r) => ({
          name: r.name.slice(-80), type: r.initiatorType, start: Math.round(r.startTime), end: Math.round(r.responseEnd),
          encoded: r.encodedBodySize, transfer: r.transferSize,
        })));
        const navigation = await page.evaluate(() => {
          const n = performance.getEntriesByType("navigation")[0];
          return { ttfb: Math.round(n.responseStart), domInteractive: Math.round(n.domInteractive), dcl: Math.round(n.domContentLoadedEventEnd),
            load: Math.round(n.loadEventEnd), htmlKB: Math.round(n.encodedBodySize / 1024), htmlRawKB: Math.round(n.decodedBodySize / 1024) };
        });
        const domNodes = await page.evaluate(() => document.getElementsByTagName("*").length);
        Object.assign(record, since === 0 ? navigation : {}, { domNodes }, analyse(observed, resources, kind, since), {
          requests: requests.filter((r) => since === 0 || r.start >= since - 50).slice(0, 25), errors });
        if (run === 0) await page.screenshot({ path: `${OUT}/${variant.name}-${device.name}-${scenario.name}.png` }).catch(() => {});
      } catch (error) {
        record.error = String(error).slice(0, 400);
      }
      await context.close();
      results.push(record);
      console.log(`${variant.name} ${device.name} ${scenario.name} #${run}: content ${record.content ?? "-"} ms, map ${record.map ?? "-"} ms, skeleton ${record.skeletonMs ?? "-"} ms, blank ${record.blankMs ?? "-"} ms, ttfb ${record.ttfb ?? "-"}, lcp ${record.lcp ?? "-"}, cls ${record.cls ?? "-"}, tbt ${record.tbt ?? "-"}${record.error ? ` ERROR ${record.error}` : ""}`);
    }
  }
}
await browser.close();

const summary = {};
for (const record of results) {
  const key = `${VARIANTS.length > 1 ? `${record.variant} ` : ""}${record.device} ${record.scenario}`;
  (summary[key] ??= []).push(record);
}
const table = Object.entries(summary).map(([key, records]) => {
  const pick = (field) => median(records.map((r) => r[field]));
  return {
    key, runs: records.length, errors: records.filter((r) => r.error).length,
    ttfb: pick("ttfb"), fcp: pick("fcp"), firstSkeleton: pick("firstSkeleton"), content: pick("content"), map: pick("map"),
    skeletonMs: pick("skeletonMs"), blankMs: pick("blankMs"), lcp: pick("lcp"), cls: median(records.map((r) => r.cls)),
    tbt: pick("tbt"), longTaskMs: pick("longTaskMs"), jsKB: pick("jsKB"), htmlKB: pick("htmlKB"), htmlRawKB: pick("htmlRawKB"), domNodes: pick("domNodes"),
  };
});
console.table(table);
await writeFile(`${OUT}/summary.json`, JSON.stringify({ base: BASE, club: CLUB, runs: RUNS, at: new Date().toISOString(), table, results }, null, 2));
