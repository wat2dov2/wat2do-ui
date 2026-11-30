// Films production pages frame by frame on a phone (Chrome's screencast, and
// WebKit through Playwright's video), for diagnosing loading stutter without a
// browser on the Mac. Diagnostic only; not part of CI.
//
// Every frame is labelled with what the page's content area shows at that
// moment (blank, a loading skeleton, the club, the list it came from), read
// from the DOM each animation frame, so a sheet reads as a sequence:
// events -> blank -> club-skeleton -> club.
import { chromium, webkit } from "playwright";
import sharp from "sharp";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";

const run = promisify(execFile);

const OUT = process.env.OUT ?? "film";
const BASE = process.env.BASE ?? "https://uwaterloo.wat2do.io";
const ONLY = process.env.ONLY ? new Set(process.env.ONLY.split(",")) : null;
const PHONE = {
  label: "chrome", viewport: { width: 390, height: 844 }, deviceScaleFactor: 1, cpu: 4, isMobile: true, hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1",
};
// Safari's engine. It has no CDP screencast, so it is filmed through Playwright's video.
const IPHONE = {
  label: "webkit", browser: "webkit", viewport: { width: 393, height: 852 }, deviceScaleFactor: 1, isMobile: true, hasTouch: true,
  userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1",
};

const CLUB = process.env.CLUB_PATH ?? "/clubs/6721";
const BADGE = 'a[data-slot="club-badge"][href^="/clubs/"]';
const CLUB_CARD = "article[data-club-card] h3 a";
// Direct opens: the CloudFront copy (warmed first), then a copy CloudFront has
// to render (a query string it has never seen). Taps: the club badge on an
// event card in the events list, and a club card in the clubs list.
const flows = (device) => [
  { name: `${device.label}-direct-club`, device, warm: CLUB, steps: [{ goto: CLUB }, { wait: 6000 }] },
  { name: `${device.label}-direct-club-uncached`, device, steps: [{ goto: `${CLUB}?film=${Date.now()}${device.label}` }, { wait: 6000 }] },
  { name: `${device.label}-events-tap-badge`, device, film: "at-tap", steps: [{ goto: "/events" }, { wait: 8000 }, { reveal: BADGE }, { wait: 800 }, { tap: BADGE }, { wait: 6000 }] },
  // A tap as soon as the list is on screen, before a phone has finished starting the page up.
  { name: `${device.label}-events-early-tap`, device, film: "at-tap", steps: [{ goto: "/events" }, { visible: BADGE }, { tap: BADGE }, { wait: 6000 }] },
  { name: `${device.label}-clubs-tap-card`, device, film: "at-tap", steps: [{ goto: "/clubs" }, { wait: 8000 }, { reveal: CLUB_CARD }, { wait: 800 }, { tap: CLUB_CARD }, { wait: 6000 }] },
];
// The events list opened from a link, filmed through its hydration (WebKit has reported a
// hydration text mismatch there, which re-renders part of the page in the browser).
const pageLoads = (device) => [
  { name: `${device.label}-direct-events`, device, warm: "/events", steps: [{ goto: "/events" }, { wait: 8000 }] },
];
const SCENARIOS = [...flows(PHONE), ...flows(IPHONE), ...pageLoads(PHONE), ...pageLoads(IPHONE)].filter((scenario) => !ONLY || ONLY.has(scenario.name));

const OBSERVE = () => {
  // What the content area shows, logged whenever it changes (to the runner, so
  // it survives a full page load). Hidden streamed content does not count.
  const describe = (node) => {
    const key = node.getAttribute("data-slot") ?? node.getAttribute("data-skeleton-key");
    return `${node.tagName.toLowerCase()}${key ? `[${key}]` : ""}`;
  };
  const stateOf = () => {
    const main = document.querySelector("[data-slot=page-content]");
    if (!main) return document.body ? "no-content-area" : "no-body";
    const shown = (selector) => {
      const element = main.querySelector(selector);
      return Boolean(element && !element.closest("[hidden]") && element.getBoundingClientRect().height > 0);
    };
    if (shown("[data-slot=club-details]")) return "club";
    if (shown("[data-slot=club-details-loading]")) return "club-skeleton";
    if (shown("[data-slot=discovery-loading]")) return "list-skeleton";
    if (shown("[data-event-card]")) return "events-list";
    if (shown("[data-club-card]")) return "clubs-list";
    const first = [...main.children].find((child) => child.getBoundingClientRect().height > 0);
    return first ? `other:${describe(first)}` : "blank";
  };
  let last = null;
  let frames = 0;
  const watch = () => {
    frames += 1;
    const state = stateOf();
    if (state !== last) {
      last = state;
      console.debug(`FILM_STATE ${JSON.stringify({ t: Math.round(performance.timeOrigin + performance.now()), state, path: location.pathname })}`);
    }
    if (frames < 1500) requestAnimationFrame(watch);
  };
  // The content area's text as the server sent it, to compare with what the browser
  // shows once it has started the page up (a hydration mismatch re-renders text).
  document.addEventListener("DOMContentLoaded", () => {
    window.__serverText = document.querySelector("[data-slot=page-content]")?.innerText ?? null;
  });
  if (document.readyState === "loading") document.addEventListener("readystatechange", () => requestAnimationFrame(watch), { once: true });
  requestAnimationFrame(watch);
};

const SHORT = { "club-skeleton": "skeleton", "list-skeleton": "list-skel", "events-list": "events", "clubs-list": "clubs", "no-content-area": "no-area" };

/** WebKit has no screencast: read the frames back out of Playwright's video of the page. */
async function videoFrames(videoPath, filmOffsetMs) {
  const dir = `${videoPath}.frames`;
  await mkdir(dir, { recursive: true });
  const fps = 50;
  await run("ffmpeg", ["-loglevel", "error", "-i", videoPath, "-vf", `fps=${fps}`, `${dir}/%05d.jpg`]);
  const files = (await readdir(dir)).filter((file) => file.endsWith(".jpg")).sort();
  const frames = [];
  for (const [index, file] of files.entries()) {
    const t = Math.round((index * 1000) / fps - filmOffsetMs);
    if (t >= -100) frames.push({ t, data: await readFile(`${dir}/${file}`) });
  }
  return frames;
}

const stateAt = (states, t) => {
  let current = "-";
  for (const entry of states) if (entry.t <= t) current = entry.state;
  return current;
};

async function contactSheet(frames, states, file, columns, tileWidth) {
  if (frames.length === 0) return [];
  // Keep a frame only when it differs visibly from the last one kept.
  const kept = [];
  let previous = null;
  for (const frame of frames) {
    const probe = await sharp(frame.data).resize(48, 30, { fit: "fill" }).greyscale().raw().toBuffer();
    let diff = Infinity;
    if (previous) {
      let sum = 0;
      for (let i = 0; i < probe.length; i += 1) sum += Math.abs(probe[i] - previous[i]);
      diff = sum / probe.length;
    }
    if (diff > 0.6) { kept.push(frame); previous = probe; }
  }
  const tiles = kept.slice(0, 40);
  const meta = await sharp(tiles[0].data).metadata();
  const tileHeight = Math.round((meta.height / meta.width) * tileWidth);
  const label = 32;
  const rows = Math.ceil(tiles.length / columns);
  const composites = [];
  const sequence = [];
  for (const [index, frame] of tiles.entries()) {
    const left = (index % columns) * (tileWidth + 6);
    const top = Math.floor(index / columns) * (tileHeight + label + 6);
    const state = stateAt(states, frame.t);
    sequence.push({ frame: index, t: frame.t, state });
    composites.push({ input: await sharp(frame.data).resize(tileWidth, tileHeight, { fit: "fill" }).toBuffer(), left, top: top + label });
    const text = `<svg width="${tileWidth}" height="${label}"><rect width="100%" height="100%" fill="#222"/>` +
      `<text x="4" y="13" font-size="12" font-family="monospace" fill="#fff">${index}: +${frame.t} ms</text>` +
      `<text x="4" y="27" font-size="12" font-family="monospace" fill="#ffd166">${SHORT[state] ?? state}</text></svg>`;
    composites.push({ input: Buffer.from(text), left, top });
  }
  await sharp({ create: { width: columns * (tileWidth + 6), height: rows * (tileHeight + label + 6), channels: 3, background: "#888" } })
    .composite(composites).jpeg({ quality: 80 }).toFile(file);
  return sequence;
}

const browsers = { chromium: await chromium.launch(), webkit: await webkit.launch() };
await mkdir(OUT, { recursive: true });
const summary = [];
for (const scenario of SCENARIOS) {
  const { cpu = 1, browser: engine = "chromium", label: _label, ...options } = scenario.device;
  if (scenario.warm) await fetch(`${BASE}${scenario.warm}`, { headers: { "user-agent": options.userAgent, "accept-encoding": "br, gzip" } }).then((r) => r.arrayBuffer()).catch(() => {});
  const filmsVideo = engine === "webkit";
  const context = await browsers[engine].newContext(filmsVideo
    ? { ...options, recordVideo: { dir: `${OUT}/video-${scenario.name}`, size: options.viewport } }
    : options);
  const page = await context.newPage();
  const pageCreatedAt = Date.now();
  await page.addInitScript(OBSERVE);
  const cdp = filmsVideo ? null : await context.newCDPSession(page);
  if (cdp && cpu > 1) await cdp.send("Emulation.setCPUThrottlingRate", { rate: cpu });
  // A phone on good 4G, as in perf.mjs.
  if (cdp && cpu > 1) {
    await cdp.send("Network.enable");
    await cdp.send("Network.emulateNetworkConditions", { offline: false, latency: 40, downloadThroughput: (12 * 1024 * 1024) / 8, uploadThroughput: (4 * 1024 * 1024) / 8 });
  }
  let frames = [];
  let filmStart = null;
  cdp?.on("Page.screencastFrame", async ({ data, metadata, sessionId }) => {
    const at = metadata.timestamp * 1000;
    if (filmStart != null) frames.push({ t: Math.round(at - filmStart), data: Buffer.from(data, "base64") });
    await cdp.send("Page.screencastFrameAck", { sessionId }).catch(() => {});
  });
  const startFilm = async () => {
    filmStart = Date.now();
    await cdp?.send("Page.startScreencast", { format: "jpeg", quality: 70, everyNthFrame: 1 });
  };
  const since = () => (filmStart == null ? null : Date.now() - filmStart);
  const states = [];
  const errors = [];
  const loads = [];
  const requests = [];
  page.on("console", (message) => {
    const text = message.text();
    if (text.startsWith("FILM_STATE ")) {
      const entry = JSON.parse(text.slice(11));
      states.push({ ...entry, t: filmStart == null ? null : entry.t - filmStart, epoch: entry.t });
    } else if (message.type() === "error") errors.push(text.slice(0, 600));
  });
  page.on("pageerror", (error) => errors.push(`pageerror: ${String(error).slice(0, 300)}`));
  page.on("framenavigated", (frame) => { if (frame === page.mainFrame()) loads.push({ t: since(), url: frame.url().replace(BASE, "") }); });
  page.on("request", (request) => {
    const url = request.url();
    if (request.resourceType() === "document" || /[?&]_rsc=/.test(url) || request.headers()["rsc"] === "1") {
      const entry = { t: since(), kind: request.resourceType() === "document" ? "document" : "rsc", url: url.replace(BASE, "").slice(0, 90),
        prefetch: request.headers()["next-router-prefetch"] ?? request.headers()["next-router-segment-prefetch"] ?? null };
      requests.push(entry);
      request.response().then(async (response) => {
        entry.status = response?.status();
        entry.cache = response?.headers()["x-cache"] ?? null;
        entry.responseAt = since();
        await response?.finished().catch(() => {});
        entry.doneAt = since();
      }).catch(() => {});
    }
  });
  const marks = [];
  try {
    for (const step of scenario.steps) {
      if (step.goto) {
        if (scenario.film !== "at-tap" && filmStart == null) await startFilm();
        marks.push({ step: `goto ${step.goto}`, t: since() });
        await page.goto(`${BASE}${step.goto}`, { waitUntil: "commit" });
      }
      if (step.reveal) await page.locator(step.reveal).first().scrollIntoViewIfNeeded({ timeout: 10000 });
      if (step.visible) await page.locator(step.visible).first().waitFor({ state: "visible", timeout: 15000 });
      if (step.tap) {
        if (scenario.film === "at-tap") await startFilm();
        const target = page.locator(step.tap).first();
        marks.push({ step: `tap ${step.tap}`, t: since(), href: await target.getAttribute("href").catch(() => null) });
        await target.tap({ timeout: 10000 });
      }
      if (step.wait) await page.waitForTimeout(step.wait);
    }
  } catch (error) {
    marks.push({ error: String(error) });
  }
  await cdp?.send("Page.stopScreencast").catch(() => {});
  // Text the browser changed after the server's HTML: lines only one side has.
  const texts = await page.evaluate(() => ({ server: window.__serverText ?? null, client: document.querySelector("[data-slot=page-content]")?.innerText ?? null })).catch(() => null);
  let textDiff = null;
  if (scenario.film !== "at-tap" && texts?.server && texts?.client) {
    const serverLines = texts.server.split("\n").map((line) => line.trim()).filter(Boolean);
    const clientLines = texts.client.split("\n").map((line) => line.trim()).filter(Boolean);
    const serverSet = new Set(serverLines);
    const clientSet = new Set(clientLines);
    const show = (line) => JSON.stringify(line).replace(/[\u2000-\u206f\u00a0\u202f]/g, (c) => `<U+${c.charCodeAt(0).toString(16)}>`);
    textDiff = {
      serverOnly: serverLines.filter((line) => !clientSet.has(line)).slice(0, 15).map(show),
      clientOnly: clientLines.filter((line) => !serverSet.has(line)).slice(0, 15).map(show),
    };
  }
  await page.screenshot({ path: `${OUT}/${scenario.name}-final.png` }).catch(() => {});
  const video = page.video();
  await context.close();
  if (video) frames = await videoFrames(await video.path(), filmStart - pageCreatedAt).catch((error) => { marks.push({ error: String(error) }); return []; });
  const filmedStates = states.filter((entry) => entry.t != null && entry.t >= -50);
  // The state the film opens on is the last one logged before it started.
  const opening = states.filter((entry) => entry.t == null || entry.t < -50).at(-1);
  const timeline = opening ? [{ ...opening, t: 0 }, ...filmedStates] : filmedStates;
  const sequence = await contactSheet(frames, timeline, `${OUT}/${scenario.name}.jpg`, 8, 195);
  summary.push({ name: scenario.name, frames: frames.length, marks, loads, requests, states: timeline.map(({ t, state, path }) => ({ t, state, path })), sequence, errors, textDiff });
  console.log(`\n${scenario.name}: ${frames.length} frames, loads ${loads.length}`);
  console.log(`  states: ${timeline.map((entry) => `${entry.state}@${entry.t}`).join(" -> ")}`);
  console.log(`  frames: ${sequence.map((entry) => `${entry.frame}:${SHORT[entry.state] ?? entry.state}@${entry.t}`).join(" ")}`);
  for (const entry of requests) console.log(`  ${entry.kind} @${entry.t} ${entry.status ?? "?"} ${entry.cache ?? ""} resp@${entry.responseAt ?? "?"} done@${entry.doneAt ?? "?"} ${entry.prefetch ? `prefetch=${entry.prefetch}` : ""} ${entry.url}`);
  for (const entry of loads) console.log(`  load @${entry.t} ${entry.url}`);
  if (errors.length) console.log(`  errors: ${errors.slice(0, 5).join(" | ")}`);
  if (textDiff && (textDiff.serverOnly.length || textDiff.clientOnly.length)) {
    console.log(`  server-only text: ${textDiff.serverOnly.join(" | ")}`);
    console.log(`  client-only text: ${textDiff.clientOnly.join(" | ")}`);
  }
}
await writeFile(`${OUT}/summary.json`, JSON.stringify(summary, null, 2));
await Promise.all(Object.values(browsers).map((browser) => browser.close()));
