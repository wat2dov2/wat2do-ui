/**
 * Builds each school's event mosaic from that school's own posters: its events
 * that are over and its positions, up to TOTAL_POSTERS of them, chosen so the
 * logo's colours and the dark headline letters have deep pools. For each school
 * it writes into `<folder>/site`, which is served at /images/event-mosaics:
 *
 *   <school>.json                    what the page reads first: the version, each
 *                                    poster's dominant colour and a tiny copy of
 *                                    the atlas for first paint; replaced in place
 *   <school>-<version>.webp          the atlas, one small tile a poster
 *   <school>-<version>-events.json   what each poster's event card shows, in the
 *                                    same order, loaded once a square is hovered
 *
 * The version is a hash of the two files that carry it, so they never change. A
 * school whose posters cannot spell the logo gets a <school>.json with none, and
 * the page draws plain squares in the school's colours instead.
 *
 * Reads the public API (every event that is over: its date, place and title no
 * longer change, so a card built from these files stays right) and each poster's
 * stored thumbnail, once: `<folder>/tiles` keeps the shrunk posters between runs.
 *
 *   npm run build-event-mosaic -- --folder ~/wat2do-data/event-mosaics
 *   npm run build-event-mosaic -- --folder /tmp/mosaics --school utsg --school ocadu
 */
import { createHash } from "node:crypto";
import { mkdir, readFile, readdir, rename, rm, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { parseArgs } from "node:util";
import sharp from "sharp";
import discoveryCache from "../../backend/controlbox/discovery_cache.json" with { type: "json" };
import imageDelivery from "../../backend/controlbox/image_delivery.json" with { type: "json" };
import uploads from "../../backend/controlbox/uploads.json" with { type: "json" };
import logo from "../src/assets/wat2do-logo-mask.json" with { type: "json" };

/** Pixels per poster side: twice the largest cell the page draws (16 CSS px, the closing card), so every cell is crisp on a 2x screen. */
const TILE_PIXELS = 32;
const TILE_BYTES = TILE_PIXELS * TILE_PIXELS * 3;
/** Pixels per poster side in the first-paint atlas, drawn smoothed until the full one arrives. */
const PREVIEW_TILE_PIXELS = 8;
/** Posters per atlas row. */
const ATLAS_COLUMNS = 30;
/** Posters in the atlas: enough that the grid rarely shows one twice. */
const TOTAL_POSTERS = 1200;
/**
 * Posters chosen first for each logo colour, by how closely and how much of
 * each poster wears it, so the logo and the black headline have deep pools of
 * untouched posters: blue for the lettering, black for the goose and every
 * headline letter, brown for the goose's body.
 */
const LOGO_PICKS = { b: 260, k: 340, n: 140 };
/** Then the newest of each headline topic, so the grid shows them too. */
const TOPIC_PICKS = { networking: 120, social: 120 };
/** How near (RGB distance) a dominant colour must be to stand for a logo colour: the page's own limit (LOGO_MATCH_DISTANCE in eventPixelMosaic.ts). */
const LOGO_MATCH_DISTANCE = 120;
/** Fewer posters than this near any one of the logo's colours cannot spell it, so the school shows none. */
const LOGO_MIN_POSTERS = 4;
/** Fewer posters than this in all look like one wallpaper repeated, so the school shows none. */
const MIN_POSTERS = 100;
const PAGE_SIZE = 100;
/** How long after its last date ends (or starts, with no end) an event counts as over. */
const OVER_AFTER_MS = 24 * 60 * 60 * 1000;
const DOWNLOAD_CONCURRENCY = 8;
/** How long a replaced version stays up, for pages still open on it and copies of the .json still cached. */
const KEEP_OLD_VERSIONS_MS = 7 * 24 * 60 * 60 * 1000;

const { values: options } = parseArgs({
  options: {
    folder: { type: "string" },
    school: { type: "string", multiple: true },
    api: { type: "string", default: "https://api.wat2do.io" },
  },
});
if (!options.folder) throw new Error("--folder says where the mosaics go");
const siteFolder = path.join(options.folder, "site");
const tilesFolder = path.join(options.folder, "tiles");

/** The stored thumbnail beside an uploaded poster (see `posterThumbnailUrl` in src/shared/utils/media.ts). */
function thumbnailUrl(src) {
  const url = new URL(src);
  const folder = "/event-images/";
  if (url.origin !== imageDelivery.media_origin || !url.pathname.startsWith(folder)) return src;
  const name = url.pathname.slice(folder.length);
  const stem = name.includes(".") ? name.slice(0, name.lastIndexOf(".")) : name;
  return `${url.origin}${folder}${stem}${uploads.thumbnail_suffix}`;
}

async function fetchJson(route, params) {
  const url = `${options.api.replace(/\/$/, "")}${route}?${new URLSearchParams(params)}`;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  return response.json();
}

/** Every live school's slug, or an error once the API's limit may have cut the list off. */
async function fetchSchools() {
  const limit = discoveryCache.maximum_school_count;
  const schools = await fetchJson("/schools", { q: "", limit: String(limit) });
  if (schools.length >= limit)
    throw new Error("The list of schools may be truncated; raise maximum_school_count in backend/controlbox/discovery_cache.json");
  return schools.map(({ slug }) => slug);
}

/** Every item of one of the API's paged lists. */
async function fetchAll(route, params) {
  const items = [];
  for (let page = 1; ; page += 1) {
    const body = await fetchJson(route, { ...params, page: String(page), page_size: String(PAGE_SIZE) });
    items.push(...body.items);
    if (page >= body.total_pages) return items;
  }
}

/**
 * Which headline topic an event's poster belongs to, from what the feed already
 * knows: employer events and business clubs are networking, games and
 * recreation clubs are social. Everything else shows only in the mixed grid.
 */
function eventTopic(event) {
  if (event.employers_on_campus || event.category === "Business") return "networking";
  if (event.category === "Games & Recreation") return "social";
  return "other";
}

/** Whether every date of an event is over; an event without a date is not. */
function isOver(event) {
  const occurrences = event.occurrences ?? [];
  return occurrences.length > 0
    && occurrences.every(({ dtstart_utc, dtend_utc }) => Date.parse(dtend_utc ?? dtstart_utc) + OVER_AFTER_MS < Date.now());
}

/** What the event's card shows, under the API's own names; what is empty is left out (see mosaicEvents.ts). */
function cardDetails(event) {
  const details = {
    title: event.title,
    location: event.location,
    price: event.price,
    food: event.food,
    registration: event.registration,
    source_image_url: event.source_image_url,
    club_id: event.club_id,
    club: event.club,
    club_logo_url: event.club_logo_url,
    cohosts: event.cohosts,
    verified: event.verified,
  };
  return {
    id: event.id,
    ...Object.fromEntries(Object.entries(details).filter(([, value]) => value && !(Array.isArray(value) && value.length === 0))),
    occurrences: event.occurrences.map(({ dtstart_utc, dtend_utc }) => ({ dtstart_utc, ...(dtend_utc && { dtend_utc }) })),
  };
}

/**
 * The school's posters, each once, newest event first, then the positions'. A
 * position's poster has no event card (`details` null): its deadline can still
 * move, and a poster an event shares is the event's.
 */
async function collectPosters(school) {
  const byImage = new Map();
  for (const event of await fetchAll("/events/", { school, include_past: "true" })) {
    if (!event.source_image_url || event.cancelled || !isOver(event)) continue;
    if (byImage.get(event.source_image_url)?.id > event.id) continue;
    byImage.set(event.source_image_url, { id: event.id, topic: eventTopic(event), details: cardDetails(event) });
  }
  const events = [...byImage].map(([image, event]) => ({ image, ...event })).sort((a, b) => b.id - a.id);
  const positions = new Set((await fetchAll("/positions/", { school, include_closed: "true" }))
    .filter((position) => position.is_active && position.source_image_url && !byImage.has(position.source_image_url))
    .map((position) => position.source_image_url));
  return [...events, ...[...positions].map((image) => ({ image, topic: "other", details: null }))];
}

/** Whether an address is a full web one; an event's image has been "./image-0.jpg" (uwo, 2026-12-25). */
const isWebAddress = (url) => URL.canParse(url) && ["http:", "https:"].includes(new URL(url).protocol);

/** One poster as TILE_PIXELS square raw RGB, or null when it cannot be read. */
async function shrinkPoster(url) {
  if (!isWebAddress(url)) return null;
  for (const candidate of new Set([thumbnailUrl(url), url])) {
    try {
      const response = await fetch(candidate);
      if (!response.ok) continue;
      return await sharp(Buffer.from(await response.arrayBuffer()))
        .resize(TILE_PIXELS, TILE_PIXELS, { fit: "cover", position: "attention" })
        .removeAlpha()
        .raw()
        .toBuffer();
    } catch {
      // A missing or unreadable file falls through to the original, then to skipping it.
    }
  }
  return null;
}

/** The posters an earlier run already shrunk, by address. */
async function keptTiles(school) {
  try {
    const images = JSON.parse(await readFile(path.join(tilesFolder, `${school}.json`), "utf8"));
    const tiles = await readFile(path.join(tilesFolder, `${school}.rgb`));
    return new Map(images.map((image, index) => [image, tiles.subarray(index * TILE_BYTES, (index + 1) * TILE_BYTES)]));
  } catch {
    // The school's first run, or a file cut short: every poster is read again.
    return new Map();
  }
}

/** Writes a file whole or not at all, so a run that stops halfway never leaves half of one. */
async function replaceFile(file, data) {
  await writeFile(`${file}.partial`, data);
  await rename(`${file}.partial`, file);
}

/** Every poster that can be read with its tile, reading only those no earlier run did. */
async function shrinkAll(school, posters) {
  const kept = await keptTiles(school);
  const unread = posters.filter(({ image }) => !kept.has(image));
  async function worker() {
    for (let poster = unread.shift(); poster; poster = unread.shift()) {
      const tile = await shrinkPoster(poster.image);
      if (tile) kept.set(poster.image, tile);
    }
  }
  const added = unread.length;
  await Promise.all(Array.from({ length: DOWNLOAD_CONCURRENCY }, worker));
  const readable = posters.filter(({ image }) => kept.has(image)).map((poster) => ({ ...poster, tile: kept.get(poster.image) }));
  if (added > 0) {
    await replaceFile(path.join(tilesFolder, `${school}.rgb`), Buffer.concat(readable.map(({ tile }) => tile)));
    await replaceFile(path.join(tilesFolder, `${school}.json`), JSON.stringify(readable.map(({ image }) => image)));
  }
  return readable;
}

/** The tiles packed into one WebP, each `tilePixels` a side. */
function packAtlas(tiles, tilePixels, quality) {
  const rows = Math.ceil(tiles.length / ATLAS_COLUMNS);
  const width = ATLAS_COLUMNS * TILE_PIXELS;
  const atlas = Buffer.alloc(width * rows * TILE_BYTES / TILE_PIXELS);
  tiles.forEach((tile, index) => {
    const left = (index % ATLAS_COLUMNS) * TILE_PIXELS;
    const top = Math.floor(index / ATLAS_COLUMNS) * TILE_PIXELS;
    for (let y = 0; y < TILE_PIXELS; y += 1) {
      tile.copy(atlas, ((top + y) * width + left) * 3, y * TILE_PIXELS * 3, (y + 1) * TILE_PIXELS * 3);
    }
  });
  return sharp(atlas, { raw: { width, height: rows * TILE_PIXELS, channels: 3 } })
    .resize(ATLAS_COLUMNS * tilePixels, rows * tilePixels, { kernel: "lanczos3" })
    .webp({ quality, effort: 6, smartSubsample: true })
    .toBuffer();
}

const hex = (rgb) => `#${rgb.map((value) => value.toString(16).padStart(2, "0")).join("")}`;
const distance = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2]);

/**
 * A poster's dominant colour: k-means over its pixels, the centre of the
 * largest cluster, with the share of the poster it covers. An average would
 * call a blue-and-orange poster grey; this calls it blue or orange.
 */
function dominantColour(tile) {
  const pixels = [];
  // Every second pixel in both directions is plenty for a colour census.
  for (let y = 0; y < TILE_PIXELS; y += 2) {
    for (let x = 0; x < TILE_PIXELS; x += 2) {
      const offset = (y * TILE_PIXELS + x) * 3;
      pixels.push([tile[offset], tile[offset + 1], tile[offset + 2]]);
    }
  }
  const byLight = [...pixels].sort((a, b) => a[0] + a[1] + a[2] - (b[0] + b[1] + b[2]));
  let centres = [0.1, 0.4, 0.6, 0.9].map((share) => [...byLight[Math.floor(share * (byLight.length - 1))]]);
  let members = [];
  for (let round = 0; round < 10; round += 1) {
    members = centres.map(() => []);
    for (const pixel of pixels) {
      let best = 0;
      for (let index = 1; index < centres.length; index += 1) if (distance(pixel, centres[index]) < distance(pixel, centres[best])) best = index;
      members[best].push(pixel);
    }
    centres = centres.map((centre, index) => members[index].length
      ? [0, 1, 2].map((channel) => members[index].reduce((sum, pixel) => sum + pixel[channel], 0) / members[index].length)
      : centre);
  }
  const largest = members.reduce((best, cluster, index) => (cluster.length > members[best].length ? index : best), 0);
  // Rounded, so the build judges the same colours the page reads.
  const rgb = centres[largest].map(Math.round);
  return { colour: hex(rgb), share: Math.round((members[largest].length / pixels.length) * 100) / 100, rgb };
}

const LOGO_RGB = Object.fromEntries(Object.entries(logo.colours).map(([letter, value]) => [letter, [1, 3, 5].map((start) => Number.parseInt(value.slice(start, start + 2), 16))]));

/**
 * The posters that best wear each logo colour, then the newest of each
 * headline topic, then the newest of the rest, up to TOTAL_POSTERS, each once.
 */
function choosePosters(posters) {
  const chosen = new Set();
  for (const [letter, target] of Object.entries(LOGO_RGB)) {
    posters
      .filter((entry) => !chosen.has(entry))
      .sort((a, b) => distance(a.dominant.rgb, target) / a.dominant.share - distance(b.dominant.rgb, target) / b.dominant.share)
      .slice(0, LOGO_PICKS[letter])
      .forEach((entry) => chosen.add(entry));
  }
  for (const [topic, picks] of Object.entries(TOPIC_PICKS)) {
    posters.filter((entry) => entry.topic === topic && !chosen.has(entry)).slice(0, picks).forEach((entry) => chosen.add(entry));
  }
  for (const entry of posters) {
    if (chosen.size >= TOTAL_POSTERS) break;
    chosen.add(entry);
  }
  return [...chosen];
}

/** How many posters stand for each of the logo's colours. */
const logoPosters = (posters) => Object.fromEntries(Object.entries(LOGO_RGB)
  .map(([letter, target]) => [letter, posters.filter(({ dominant }) => distance(dominant.rgb, target) <= LOGO_MATCH_DISTANCE).length]));

/** Drops the versions replaced over a week ago. */
async function dropOldVersions(school, version) {
  for (const file of await readdir(siteFolder)) {
    if (!file.startsWith(`${school}-`) || file.startsWith(`${school}-${version}`)) continue;
    const { mtimeMs } = await stat(path.join(siteFolder, file));
    if (mtimeMs + KEEP_OLD_VERSIONS_MS < Date.now()) await rm(path.join(siteFolder, file));
  }
}

async function buildSchool(school) {
  const posters = await collectPosters(school);
  const readable = (await shrinkAll(school, posters)).map((entry) => ({ ...entry, dominant: dominantColour(entry.tile) }));
  // A few posters are always gone, and are skipped; with none left the school keeps its last mosaic.
  if (posters.length > 0 && readable.length === 0) throw new Error(`none of its ${posters.length} posters could be read`);
  const packed = choosePosters(readable);
  const near = logoPosters(packed);
  const summary = `${school}: ${posters.length} posters (${posters.filter(({ details }) => !details).length} positions), ${posters.length - readable.length} skipped, ${packed.length} packed, logo blue ${near.b} black ${near.k} brown ${near.n}`;
  const pointer = path.join(siteFolder, `${school}.json`);
  if (packed.length < MIN_POSTERS || Object.values(near).some((count) => count < LOGO_MIN_POSTERS)) {
    await replaceFile(pointer, JSON.stringify({ posters: [] }));
    console.log(`${summary}; too few, plain squares`);
    return;
  }

  const tiles = packed.map(({ tile }) => tile);
  const atlas = await packAtlas(tiles, TILE_PIXELS, 70);
  const preview = await packAtlas(tiles, PREVIEW_TILE_PIXELS, 70);
  const events = JSON.stringify({ school, events: packed.map(({ details }) => details) });
  const version = createHash("sha256").update(atlas).update(events).digest("hex").slice(0, 12);
  await writeFile(path.join(siteFolder, `${school}-${version}.webp`), atlas);
  await writeFile(path.join(siteFolder, `${school}-${version}-events.json`), events);
  // Last, so it never names files that are not there.
  const manifest = JSON.stringify({
    version,
    tilePixels: TILE_PIXELS,
    previewTilePixels: PREVIEW_TILE_PIXELS,
    columns: ATLAS_COLUMNS,
    preview: `data:image/webp;base64,${preview.toString("base64")}`,
    // Each poster's dominant colour and the share of the poster it covers: all the page needs to place it.
    posters: packed.map(({ dominant }) => ({ colour: dominant.colour, share: dominant.share })),
  });
  await replaceFile(pointer, manifest);
  await dropOldVersions(school, version);
  const kilobytes = (data) => Math.round(data.length / 1024);
  console.log(`${summary}; atlas ${kilobytes(atlas)} KB, ${school}.json ${kilobytes(manifest)} KB, events ${kilobytes(events)} KB`);
}

await mkdir(siteFolder, { recursive: true });
await mkdir(tilesFolder, { recursive: true });
const schools = options.school ?? await fetchSchools();
for (const school of schools) {
  try {
    await buildSchool(school);
  } catch (error) {
    // One school's failure leaves its last mosaic up and the others still build.
    console.error(`${school}: ${error.message}`);
    process.exitCode = 1;
  }
}
