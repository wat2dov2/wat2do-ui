#!/usr/bin/env node
/*
 * Checks the live site against the SEO playbook's rules (G, F, D, EV, C, S) the
 * way a crawler sees it: plain HTTP requests, no browser and no script run.
 *
 * For each school it reads /events, /clubs, /positions, two events and one
 * club from the school's own sitemap, as desktop Chrome, Googlebot and OAI-SearchBot,
 * once more as Chrome with a cache-busting query (so CloudFront renders a
 * fresh copy), plus its robots.txt, sitemap, a missing event (404) and an
 * event asked for on another school's site (308). Once per run it reads the
 * campus hub, the sitemap index, wat2do.io's robots.txt, a made-up school's
 * host (404) and the hidden test school's (open, but noindex). Requests go out
 * one at a time, a second apart by default.
 *
 * Every check prints one PASS or FAIL line. The run fails (exit 1) only when a
 * rule named in --require fails, so a deploy can gate on the rules already
 * shipped while the rest are reported.
 *
 *   node scripts/seo-check.mjs                                # every live school
 *   node scripts/seo-check.mjs --schools uwaterloo,udem,ubc --require G1,G4,F2,F3,S1,S2
 *   node scripts/seo-check.mjs --report ~/Desktop/wat2do-reports/seo-2026-12-09.md
 *
 * Options: --origin (default https://wat2do.io), --delay-ms (default 1000),
 * --agents chrome,googlebot,oai-searchbot, --require all.
 */

import { writeFileSync } from "node:fs";
import { parseArgs } from "node:util";
import discoveryCache from "../backend/controlbox/discovery_cache.json" with { type: "json" };

const { values: options } = parseArgs({
  options: {
    schools: { type: "string" },
    require: { type: "string", default: "" },
    report: { type: "string" },
    origin: { type: "string", default: "https://wat2do.io" },
    "delay-ms": { type: "string", default: "1000" },
    agents: { type: "string", default: "chrome,googlebot,oai-searchbot" },
  },
});

const ORIGIN = new URL(options.origin);
const BRAND_HOST = ORIGIN.host;
const DELAY_MS = Number(options["delay-ms"]);
const USER_AGENTS = {
  chrome: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  googlebot: "Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
  "oai-searchbot": "Mozilla/5.0 AppleWebKit/537.36 (KHTML, like Gecko); compatible; OAI-SearchBot/1.0; +https://openai.com/searchbot",
};
const AGENTS = options.agents.split(",").map((agent) => agent.trim()).filter(Boolean);
for (const agent of AGENTS) if (!(agent in USER_AGENTS)) throw new Error(`Unknown agent ${agent}; use ${Object.keys(USER_AGENTS).join(", ")}`);
const REQUIRED = new Set(options.require.split(",").map((rule) => rule.trim().toUpperCase()).filter(Boolean));

// S5: the only paths robots.txt keeps every crawler out of; the crawlers it names beside them
// (frontend/src/app/robots.ts, those that collect text for AI training) are kept out of it all,
// and none that answers a search or draws a link's preview may be among them.
const DISALLOWED_PATHS = ["/admin/", "/api/", "/auth/", "/claim/", "/club-panel/", "/design-system", "/invite/"];
const WELCOME_CRAWLERS = ["Googlebot", "Bingbot", "Applebot", "DuckDuckBot", "OAI-SearchBot", "ChatGPT-User", "PerplexityBot", "facebookexternalhit", "Twitterbot", "Discordbot"];
// A record id no school will reach, for the missing-page check.
const MISSING_RECORD_ID = 999999998;
// G13: a made-up subdomain answers 404 on every page; a hidden school's site
// (the agent tests' testu) opens, but stays out of search. Neither has a sitemap.
const UNKNOWN_SCHOOL = "zzqseotest";
const HIDDEN_SCHOOL = "testu";
const UNLISTED_PAGES = ["/landing", "/events"];
const MONTHS = /\b(Jan(uary)?|Feb(ruary)?|Mar(ch)?|Apr(il)?|May|June?|July?|Aug(ust)?|Sep(t(ember)?)?|Oct(ober)?|Nov(ember)?|Dec(ember)?|janv(ier)?|févr(ier)?|mars|avr(il)?|mai|juin|juil(let)?|août|sept(embre)?|oct(obre)?|nov(embre)?|déc(embre)?)\b/i;
const MONTH_AND_DAY = new RegExp(`(${MONTHS.source}\\.? \\d{1,2}\\b)|(\\b\\d{1,2}(er)? ${MONTHS.source})`, "i");

// ── Requests, one at a time ──────────────────────────────────────────

let lastRequestAt = 0;
let requestCount = 0;

/**
 * One plain GET, redirects not followed, at most one a `DELAY_MS`. A request that
 * got no answer is made once more, since one dropped connection in a hundred says
 * nothing about the page (2026-12-27: it failed a good release); any answer counts.
 */
async function get(url, agent = "chrome", retry = true) {
  const wait = lastRequestAt + DELAY_MS - Date.now();
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
  lastRequestAt = Date.now();
  requestCount += 1;
  try {
    const response = await fetch(url, {
      redirect: "manual",
      headers: { "user-agent": USER_AGENTS[agent], accept: "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8" },
      signal: AbortSignal.timeout(30_000),
    });
    return { url, agent, status: response.status, headers: response.headers, body: await response.text() };
  } catch (error) {
    if (retry) {
      console.log(`No answer from ${url} [${agent}] (${error?.cause ?? error}), asking once more`);
      return get(url, agent, false);
    }
    return { url, agent, status: 0, headers: new Headers(), body: "", error: String(error?.cause ?? error) };
  }
}

const siteUrl = (host, path) => `${ORIGIN.protocol}//${host}${path}`;
const schoolHost = (slug) => `${slug}.${BRAND_HOST}`;

// ── Results ───────────────────────────────────────────────────────────

const results = [];

function check(rule, where, passed, detail) {
  results.push({ rule, where, passed, detail });
  console.log(`${passed ? "PASS" : "FAIL"} ${rule.padEnd(4)} ${where}: ${detail}`);
}

// ── Reading HTML ──────────────────────────────────────────────────────

const ENTITIES = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };

function decode(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (entity, name) => {
    if (name[0] === "#") return String.fromCodePoint(name[1].toLowerCase() === "x" ? parseInt(name.slice(2), 16) : Number(name.slice(1)));
    return ENTITIES[name.toLowerCase()] ?? entity;
  });
}

const textOf = (html) => decode(html.replace(/<!--[\s\S]*?-->/g, "").replace(/<[^>]+>/g, " ")).replace(/\s+/g, " ").trim();

function attribute(tag, name) {
  const match = tag.match(new RegExp(`\\s${name}="([^"]*)"`, "i"));
  return match ? decode(match[1]) : null;
}

/** The first `<meta>` or `<link>` whose `key` attribute is `value`, and how many there are. */
function tagsWhere(html, element, key, value) {
  return [...html.matchAll(new RegExp(`<${element}\\b[^>]*\\s${key}="${value}"[^>]*>`, "gi"))].map((match) => ({ tag: match[0], at: match.index }));
}

function readPage(html) {
  const headEnd = html.indexOf("</head>");
  const title = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
  const description = tagsWhere(html, "meta", "name", "description");
  const robots = tagsWhere(html, "meta", "name", "robots");
  const canonical = tagsWhere(html, "link", "rel", "canonical");
  const ogUrl = tagsWhere(html, "meta", "property", "og:url");
  const ogLocale = tagsWhere(html, "meta", "property", "og:locale");
  const jsonLd = [...html.matchAll(/<script[^>]*type="application\/ld\+json"[^>]*>([\s\S]*?)<\/script>/gi)].map((match) => {
    try { return { at: match.index, data: JSON.parse(match[1]) }; } catch { return { at: match.index, data: null }; }
  });
  return {
    html,
    headEnd,
    titleAt: title?.index ?? -1,
    title: title ? decode(title[1]).trim() : null,
    description: description.map((meta) => ({ at: meta.at, content: attribute(meta.tag, "content") })),
    robots: robots.map((meta) => ({ at: meta.at, content: attribute(meta.tag, "content") })),
    canonical: canonical.map((link) => ({ at: link.at, href: attribute(link.tag, "href") })),
    ogUrl: ogUrl.map((meta) => attribute(meta.tag, "content")),
    ogLocale: ogLocale.map((meta) => attribute(meta.tag, "content")),
    ogTagsAt: [...html.matchAll(/<meta\b[^>]*\sproperty="(og|twitter):[^"]*"/gi)].map((match) => match.index),
    htmlLang: html.match(/<html\b[^>]*\slang="([^"]*)"/i)?.[1] ?? null,
    h1s: [...html.matchAll(/<h1\b[^>]*>([\s\S]*?)<\/h1>/gi)].map((match) => ({ at: match.index, end: match.index + match[0].length, text: textOf(match[1]) })),
    jsonLd,
  };
}

/** Every node of every JSON-LD block, `@graph` members included. */
function jsonLdNodes(page) {
  return page.jsonLd.flatMap(({ data }) => {
    if (!data) return [];
    const top = Array.isArray(data) ? data : [data];
    return top.flatMap((node) => (Array.isArray(node["@graph"]) ? node["@graph"] : [node]));
  });
}

const typesOf = (node) => [node["@type"]].flat();
/** At most five of `items`, then how many more. */
const some = (items) => `${items.slice(0, 5).join(" ")}${items.length > 5 ? ` and ${items.length - 5} more` : ""}`;
const quote = (text, length = 80) => JSON.stringify(text.length > length ? `${text.slice(0, length - 1)}…` : text);

// ── Rules ─────────────────────────────────────────────────────────────

const BANNED_TITLE = /[\p{Extended_Pictographic}✦✧✮☆❮❯˚#@\u2014]/u;
const BANNED_DESCRIPTION = /[\p{Extended_Pictographic}#\u2014]|\b(Kind|Title|When|Where|Host|Source URL):/u;
const STOCK_OPENERS = /^(Discover|Explore|Browse)\b/i;
const RELATIVE_DAYS = /\b(today|tonight|tomorrow|aujourd'hui|ce soir|demain)\b/i;
// G8: the English copy seo.ts writes, which a French school's title or description must not carry.
const ENGLISH_COPY = /\b(upcoming events|events and positions|dates, times|exec roles|updated daily|in one place)\b/i;

/**
 * G1 to G11 on one fetch of an indexable page. `canonicalUrl` is the address
 * the page should name as its own; `kind` is events, clubs, positions, event
 * or club.
 */
function checkIndexablePage(response, { school, kind, canonicalUrl, label }) {
  const where = `${school.slug} ${label} [${response.agent}]`;
  check("G1", where, response.status === 200, `HTTP ${response.status}${response.error ? ` (${response.error})` : ""}`);
  if (response.status !== 200) return null;
  const page = readPage(response.body);

  const inHead = (at) => at >= 0 && at < page.headEnd;
  const headParts = [
    ["<title>", page.titleAt],
    ["canonical", page.canonical[0]?.at ?? -1],
    ["description", page.description[0]?.at ?? -1],
    ["robots", page.robots[0]?.at ?? -1],
  ];
  const outside = headParts.filter(([, at]) => !inHead(at)).map(([name]) => name);
  const ogOutside = page.ogTagsAt.filter((at) => !inHead(at)).length;
  check("G2", where, outside.length === 0 && ogOutside === 0 && page.ogTagsAt.length > 0,
    outside.length || ogOutside ? `outside the head: ${[...outside, ...(ogOutside ? [`${ogOutside} og/twitter tags`] : [])].join(", ")}` : `title, canonical, description, robots and ${page.ogTagsAt.length} og/twitter tags in the head`);
  check("G3", where, page.robots.length === 1 && page.canonical.length === 1, `${page.robots.length} robots meta, ${page.canonical.length} canonical`);

  const headings = page.h1s.filter((h1) => h1.text);
  // Whether the h1 names the list's school is F2 and D1; whether a record's name is clean is C2.
  check("G4", where, page.h1s.length === 1 && headings.length === 1 && /[^\d\s,.]/.test(headings[0].text),
    page.h1s.length === 1 ? `one h1 ${quote(page.h1s[0].text)}` : `${page.h1s.length} h1 (${page.h1s.map((h1) => quote(h1.text, 40)).join(", ")})`);
  if (kind === "club" && headings.length === 1) {
    const name = headings[0].text;
    check("C2", where, /\p{L}/u.test(name) && !BANNED_TITLE.test(name), `club name ${quote(name)}`);
  }

  const title = page.title ?? "";
  check("G5", where, title.length > 0 && title.length <= 60 && !BANNED_TITLE.test(title), `${title.length} characters ${quote(title)}`);

  const description = page.description[0]?.content ?? "";
  const descriptionProblems = [
    description.length < 70 || description.length > 160 ? `${description.length} characters` : null,
    STOCK_OPENERS.test(description) ? "stock opener" : null,
    BANNED_DESCRIPTION.test(description) ? "emoji, hashtag, em dash or import label" : null,
    (kind === "event" || kind === "club") && RELATIVE_DAYS.test(description) ? "relative day word" : null,
  ].filter(Boolean);
  check("G6", where, descriptionProblems.length === 0, descriptionProblems.length ? `${descriptionProblems.join(", ")}: ${quote(description)}` : `${description.length} characters`);

  const canonical = page.canonical[0]?.href ?? null;
  const ldUrls = jsonLdNodes(page).filter((node) => typesOf(node).includes("Event")).map((node) => node.url);
  const disagreeing = [
    canonical !== canonicalUrl ? `canonical ${canonical}` : null,
    page.ogUrl[0] !== canonicalUrl ? `og:url ${page.ogUrl[0] ?? "missing"}` : null,
    ...ldUrls.filter((url) => url !== canonicalUrl).map((url) => `JSON-LD url ${url}`),
  ].filter(Boolean);
  check("G7", where, disagreeing.length === 0, disagreeing.length ? `want ${canonicalUrl}, got ${disagreeing.join(", ")}` : `canonical, og:url${ldUrls.length ? " and JSON-LD" : ""} name ${canonicalUrl}`);

  const french = school.language === "fr";
  const locale = page.ogLocale[0] ?? "";
  const copy = `${title} ${description}`;
  const languageProblems = [
    page.htmlLang?.slice(0, 2) !== school.language ? `html lang ${page.htmlLang}` : null,
    locale.slice(0, 2) !== school.language ? `og:locale ${locale || "missing"}` : null,
    french && (ENGLISH_COPY.test(copy) || copy.includes(` at ${school.name}`)) ? `English copy in the title or description ${quote(copy)}` : null,
    french && kind === "events" && /upcoming events/i.test(page.html) ? '"upcoming events" in the server HTML' : null,
  ].filter(Boolean);
  check("G8", where, languageProblems.length === 0, languageProblems.length ? languageProblems.join(", ") : `lang ${page.htmlLang}, og:locale ${locale}`);

  check("G9", where, !/hreflang/i.test(page.html), /hreflang/i.test(page.html) ? "hreflang in the HTML" : "no hreflang");
  const relative = page.html.match(/>(Today|Tonight|Tomorrow)</);
  check("G11", where, !relative, relative ? `server text says ${relative[1]}` : "no relative day words in server text");

  if (kind === "event" || kind === "club") {
    const robots = page.robots[0]?.content ?? "";
    check("S3", where, !/noindex/i.test(robots), `listed in the sitemap, robots ${quote(robots)}`);
  }
  return page;
}

/** F2, D1 and F3: a list page's h1 names its school, and the text right after it is a dated lead naming it again. */
function checkListIntro(page, { school, label, agent }) {
  const where = `${school.slug} ${label} [${agent}]`;
  const h1 = page.h1s[0];
  check(label === "/events" ? "F2" : "D1", where, Boolean(h1?.text.includes(school.name)), h1 ? `h1 ${quote(h1.text)}` : "no h1");
  if (!h1) return;
  const after = page.html.slice(h1.end);
  const lead = textOf(after).slice(0, 200);
  const hasTime = /<time\b[^>]*\sdatetime="[^"]+"/i.test(after.slice(0, 3000));
  check("F3", where, lead.includes(school.name) && MONTH_AND_DAY.test(lead) && hasTime,
    `${hasTime ? "" : "no <time datetime> after the h1; "}lead ${quote(lead, 140)}`);
}

// ── One school ───────────────────────────────────────────────────────

function sitemapUrls(xml) {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((match) => decode(match[1]));
}

/** Each URL once per agent, plus once more as Chrome with a cache-busting query, so both CloudFront's copy and a fresh render are read. */
async function fetchAsCrawlers(url) {
  const responses = [];
  for (const agent of AGENTS) responses.push(await get(url, agent));
  const fresh = await get(`${url}${url.includes("?") ? "&" : "?"}seocheck=${Date.now()}`, "chrome");
  responses.push({ ...fresh, agent: "chrome, fresh" });
  return responses;
}

async function checkSchool(school, otherSchool) {
  const host = schoolHost(school.slug);
  console.log(`\n## ${school.slug} (${school.name})`);

  const robots = await get(siteUrl(host, "/robots.txt"));
  const groups = robots.body.split(/\n\s*\n/).map((group) => ({
    agents: [...group.matchAll(/^User-agent:\s*(.+)$/gim)].map((match) => match[1].trim()),
    disallowed: [...group.matchAll(/^Disallow:\s*(\S+)/gim)].map((match) => match[1]),
  })).filter((group) => group.agents.length > 0);
  const everyone = groups.filter((group) => group.agents.includes("*"));
  const keptOut = groups.filter((group) => !group.agents.includes("*"));
  const disallowed = everyone.flatMap((group) => group.disallowed);
  const welcome = new Set(WELCOME_CRAWLERS.map((name) => name.toLowerCase()));
  const unwelcome = keptOut.flatMap((group) => group.agents).filter((agent) => welcome.has(agent.toLowerCase()));
  const sitemapLine = robots.body.match(/^Sitemap:\s*(\S+)/im)?.[1] ?? null;
  const robotsProblems = [
    robots.status !== 200 ? `HTTP ${robots.status}` : null,
    !/^Allow:\s*\/api\/discovery\s*$/im.test(robots.body) ? "no Allow: /api/discovery" : null,
    [...disallowed].sort().join(" ") !== [...DISALLOWED_PATHS].sort().join(" ") ? `disallows ${disallowed.join(" ")}` : null,
    keptOut.some((group) => group.disallowed.join(" ") !== "/") ? `a part of the site only for ${keptOut.flatMap((group) => group.agents).join(", ")}` : null,
    unwelcome.length > 0 ? `keeps out ${unwelcome.join(", ")}` : null,
    sitemapLine !== siteUrl(host, "/sitemap.xml") ? `Sitemap: ${sitemapLine}` : null,
  ].filter(Boolean);
  check("S5", `${school.slug} /robots.txt`, robotsProblems.length === 0, robotsProblems.length ? robotsProblems.join(", ") : `names ${sitemapLine}`);

  const sitemap = await get(siteUrl(host, "/sitemap.xml"));
  const urls = sitemapUrls(sitemap.body);
  const isUrlset = sitemap.status === 200 && /<urlset\b/.test(sitemap.body);
  check("S2", `${school.slug} /sitemap.xml`, isUrlset && urls.length > 0, `HTTP ${sitemap.status}, ${isUrlset ? "urlset" : "not a urlset"} of ${urls.length} URLs`);
  const eventUrls = urls.filter((url) => /\/events\/\d+$/.test(url));
  const clubUrls = urls.filter((url) => /\/clubs\/\d+$/.test(url));
  const pages = [
    ...["events", "clubs", "positions"].map((kind) => ({ kind, label: `/${kind}`, url: siteUrl(host, `/${kind}`) })),
    ...eventUrls.slice(0, 2).map((url) => ({ kind: "event", label: new URL(url).pathname, url })),
    ...clubUrls.slice(0, 1).map((url) => ({ kind: "club", label: new URL(url).pathname, url })),
  ];

  for (const { kind, label, url } of pages) {
    for (const response of await fetchAsCrawlers(url)) {
      const page = checkIndexablePage(response, { school, kind, canonicalUrl: url, label });
      if (!page) continue;
      const where = `${school.slug} ${label} [${response.agent}]`;
      if (kind === "events" || kind === "clubs" || kind === "positions") checkListIntro(page, { school, label, agent: response.agent });
      if (kind === "events") {
        const types = [...new Set(jsonLdNodes(page).flatMap(typesOf))].sort();
        check("F6", where, types.join(",") === "Organization,WebSite", `JSON-LD types ${types.join(", ") || "none"}`);
      }
      if (kind === "clubs" || kind === "positions" || kind === "event" || kind === "club") {
        const hub = siteUrl(BRAND_HOST, "/schools");
        check("S1", where, page.html.includes(`href="${hub}"`), page.html.includes(`href="${hub}"`) ? "footer links the campus hub" : "no link to the campus hub");
      }
      if (kind === "event") {
        const events = jsonLdNodes(page).filter((node) => typesOf(node).includes("Event")).length;
        check("EV4", where, events > 0, `${events} Event JSON-LD nodes`);
      }
    }
  }

  const missing = await get(siteUrl(host, `/events/${MISSING_RECORD_ID}`));
  check("G1", `${school.slug} /events/${MISSING_RECORD_ID}`, missing.status === 404, `missing event answers HTTP ${missing.status}`);
  if (eventUrls[0] && otherSchool) {
    const path = new URL(eventUrls[0]).pathname;
    const moved = await get(siteUrl(schoolHost(otherSchool.slug), path));
    const location = moved.headers.get("location");
    check("G1", `${otherSchool.slug} ${path}`, moved.status === 308 && location === eventUrls[0], `another school's event answers HTTP ${moved.status} to ${location}`);
  }
}

// ── Once per run ─────────────────────────────────────────────────────

async function checkSiteWide(liveSchools, checkedSchools) {
  console.log(`\n## ${BRAND_HOST}`);
  const hubUrl = siteUrl(BRAND_HOST, "/schools");
  for (const response of await fetchAsCrawlers(hubUrl)) {
    const where = `${BRAND_HOST} /schools [${response.agent}]`;
    check("G1", where, response.status === 200, `HTTP ${response.status}`);
    if (response.status !== 200) continue;
    const page = readPage(response.body);
    // The hub's own list, without the footer, whose Campuses column links a few schools again.
    const list = response.body.replace(/<footer\b[\s\S]*?<\/footer>/gi, "");
    const links = [...list.matchAll(/<a\b[^>]*href="https:\/\/([a-z0-9-]+)\.[^"/]+\/events"[^>]*>([\s\S]*?)<\/a>/gi)]
      .map((match) => ({ slug: match[1], text: textOf(match[2]) }));
    const linked = new Set(links.map((link) => link.slug));
    const missing = liveSchools.filter((school) => !linked.has(school.slug)).map((school) => school.slug);
    const extra = [...linked].filter((slug) => !liveSchools.some((school) => school.slug === slug));
    const unnamed = links.filter((link) => !link.text.includes(liveSchools.find((school) => school.slug === link.slug)?.name ?? "\u0000"));
    check("S1", where, missing.length === 0 && extra.length === 0 && unnamed.length === 0 && links.length === liveSchools.length,
      `${links.length} school links for ${liveSchools.length} live schools${missing.length ? `; missing ${some(missing)}` : ""}${extra.length ? `; not live ${some(extra)}` : ""}${unnamed.length ? `; text without the name: ${some(unnamed.map((link) => link.slug))}` : ""}`);
    check("G3", where, page.robots.length === 1 && page.canonical.length === 1 && page.canonical[0].href === hubUrl, `canonical ${page.canonical[0]?.href}, robots ${page.robots[0]?.content}`);
    check("G4", where, page.h1s.length === 1 && Boolean(page.h1s[0].text), `${page.h1s.length} h1 ${page.h1s.map((h1) => quote(h1.text)).join(", ")}`);
  }
  const fromSchool = await get(siteUrl(schoolHost(checkedSchools[0].slug), "/schools"));
  check("S1", `${checkedSchools[0].slug} /schools`, fromSchool.status === 308 && fromSchool.headers.get("location") === hubUrl,
    `HTTP ${fromSchool.status} to ${fromSchool.headers.get("location")}`);

  const robots = await get(siteUrl(BRAND_HOST, "/robots.txt"));
  const sitemapLine = robots.body.match(/^Sitemap:\s*(\S+)/im)?.[1] ?? null;
  check("S2", `${BRAND_HOST} /robots.txt`, sitemapLine === siteUrl(BRAND_HOST, "/sitemap.xml"), `Sitemap: ${sitemapLine}`);

  const index = await get(siteUrl(BRAND_HOST, "/sitemap.xml"));
  const children = sitemapUrls(index.body);
  const expected = [siteUrl(BRAND_HOST, "/brand-sitemap.xml"), ...liveSchools.map((school) => siteUrl(schoolHost(school.slug), "/sitemap.xml"))];
  const isIndex = index.status === 200 && /<sitemapindex\b/.test(index.body);
  const missingChildren = expected.filter((url) => !children.includes(url));
  const extraChildren = children.filter((url) => !expected.includes(url));
  check("S2", `${BRAND_HOST} /sitemap.xml`, isIndex && missingChildren.length === 0 && extraChildren.length === 0,
    `HTTP ${index.status}, ${isIndex ? "sitemap index" : "not a sitemap index"} of ${children.length} sitemaps for ${liveSchools.length} live schools and the brand${missingChildren.length ? `; missing ${some(missingChildren)}` : ""}${extraChildren.length ? `; extra ${some(extraChildren)}` : ""}`);
  const brand = await get(siteUrl(BRAND_HOST, "/brand-sitemap.xml"));
  const brandUrls = sitemapUrls(brand.body);
  check("S2", `${BRAND_HOST} /brand-sitemap.xml`, brand.status === 200 && brandUrls.includes(hubUrl), `HTTP ${brand.status}, ${brandUrls.length} URLs: ${brandUrls.map((url) => new URL(url).pathname).join(" ")}`);

  for (const slug of [UNKNOWN_SCHOOL, HIDDEN_SCHOOL]) {
    const host = schoolHost(slug);
    const wantStatus = slug === HIDDEN_SCHOOL ? 200 : 404;
    for (const path of UNLISTED_PAGES) {
      const response = await get(siteUrl(host, path));
      const robotsMeta = tagsWhere(response.body, "meta", "name", "robots").map((meta) => attribute(meta.tag, "content")).join(" ");
      const robotsHeader = response.headers.get("x-robots-tag") ?? "";
      check("G13", `${slug} ${path}`, response.status === wantStatus && /noindex/.test(`${robotsHeader} ${robotsMeta}`),
        `HTTP ${response.status} (want ${wantStatus}), X-Robots-Tag ${quote(robotsHeader)}, robots ${quote(robotsMeta)}`);
    }
    const hostRobots = await get(siteUrl(host, "/robots.txt"));
    check("G13", `${slug} /robots.txt`, /^Disallow:\s*\/\s*$/m.test(hostRobots.body) && !/^Sitemap:/im.test(hostRobots.body), quote(hostRobots.body.trim().replace(/\n/g, " | ")));
    const hostSitemap = await get(siteUrl(host, "/sitemap.xml"));
    const listed = hostSitemap.status === 200 ? sitemapUrls(hostSitemap.body) : [];
    check("G13", `${slug} /sitemap.xml`, listed.length === 0, `HTTP ${hostSitemap.status}, ${listed.length} URLs${listed.length ? `: ${some(listed)}` : ""}`);
    const indexed = children.filter((url) => new URL(url).host === host);
    check("G13", `${BRAND_HOST} /sitemap.xml names ${slug}`, indexed.length === 0, indexed.length ? `names ${some(indexed)}` : "not named");
  }
}

// ── Run ──────────────────────────────────────────────────────────────

const directoryLimit = discoveryCache.maximum_school_count;
const directory = await get(siteUrl(BRAND_HOST, `/api/schools?q=&limit=${directoryLimit}`), "chrome");
if (directory.status !== 200) throw new Error(`The school directory answered HTTP ${directory.status}`);
const liveSchools = JSON.parse(directory.body);
if (liveSchools.length >= directoryLimit)
  throw new Error("The list of schools may be truncated; raise maximum_school_count in backend/controlbox/discovery_cache.json");
const wanted = options.schools ? options.schools.split(",").map((slug) => slug.trim()) : liveSchools.map((school) => school.slug);
const checkedSchools = wanted.map((slug) => {
  const school = liveSchools.find((record) => record.slug === slug);
  if (!school) throw new Error(`${slug} is not a live school`);
  return school;
});

console.log(`SEO check of ${checkedSchools.length} of ${liveSchools.length} live schools on ${BRAND_HOST} as ${AGENTS.join(", ")}, ${DELAY_MS} ms apart`);
await checkSiteWide(liveSchools, checkedSchools);
for (const school of checkedSchools) {
  // An event of this school asked for on a neighbour's site should move home (G1).
  const otherSchool = liveSchools.find((record) => record.slug !== school.slug);
  await checkSchool(school, school.slug === "uwaterloo" ? liveSchools.find((record) => record.slug === "utm") ?? otherSchool : liveSchools.find((record) => record.slug === "uwaterloo") ?? otherSchool);
}

const byRule = new Map();
for (const result of results) {
  const tally = byRule.get(result.rule) ?? { passed: 0, failed: 0 };
  tally[result.passed ? "passed" : "failed"] += 1;
  byRule.set(result.rule, tally);
}
const rules = [...byRule].sort(([left], [right]) => left.localeCompare(right, "en", { numeric: true }));
const requiredFailures = results.filter((result) => !result.passed && (REQUIRED.has("ALL") || REQUIRED.has(result.rule)));

console.log(`\n## Summary: ${requestCount} requests`);
for (const [rule, { passed, failed }] of rules) {
  const gate = REQUIRED.has("ALL") || REQUIRED.has(rule) ? " (required)" : "";
  console.log(`${failed ? "FAIL" : "PASS"} ${rule.padEnd(4)} ${passed} passed, ${failed} failed${gate}`);
}

if (options.report) {
  const lines = [
    `# SEO check, ${new Date().toISOString().slice(0, 10)}`,
    "",
    `${checkedSchools.length} of ${liveSchools.length} live schools on ${BRAND_HOST}, as ${AGENTS.join(", ")}; ${requestCount} requests.`,
    "",
    "| Rule | Passed | Failed |",
    "| --- | --- | --- |",
    ...rules.map(([rule, { passed, failed }]) => `| ${rule} | ${passed} | ${failed} |`),
    "",
    "## Failures",
    "",
    ...results.filter((result) => !result.passed).map((result) => `- ${result.rule} ${result.where}: ${result.detail}`),
    "",
  ];
  writeFileSync(options.report, lines.join("\n"));
  console.log(`Report written to ${options.report}`);
}

if (requiredFailures.length > 0) {
  console.error(`\n${requiredFailures.length} required check(s) failed.`);
  process.exitCode = 1;
}
