/** Every site's sitemap: a school's lists its pages, Wat2Do's own (wat2do.io) is the index of every site's. */
export const SITEMAP_PATH = "/sitemap.xml";

/** The sitemap of Wat2Do's own pages (about, the campus hub, the legal pages), served only on wat2do.io. */
export const BRAND_SITEMAP_PATH = "/brand-sitemap.xml";

/** One page a sitemap lists, as the Sitemaps protocol (sitemaps.org) describes it. */
export interface SitemapEntry {
  url: string;
  lastModified?: Date;
  changeFrequency?: "always" | "hourly" | "daily" | "weekly" | "monthly" | "yearly" | "never";
  priority?: number;
}

const XML_ESCAPES: Record<string, string> = {
  "&": "&amp;",
  "<": "&lt;",
  ">": "&gt;",
  '"': "&quot;",
  "'": "&apos;",
};

function escapeXml(value: string): string {
  return value.replace(/[&<>"']/g, (character) => XML_ESCAPES[character]!);
}

function tag(name: string, value: string | undefined): string {
  return value === undefined ? "" : `<${name}>${escapeXml(value)}</${name}>\n`;
}

/** A sitemap listing `entries`. */
export function renderUrlset(entries: readonly SitemapEntry[]): string {
  const urls = entries.map((entry) => (
    "<url>\n"
    + tag("loc", entry.url)
    + tag("lastmod", entry.lastModified?.toISOString())
    + tag("changefreq", entry.changeFrequency)
    + tag("priority", entry.priority?.toString())
    + "</url>\n"
  ));
  return `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${urls.join("")}</urlset>\n`;
}

/** A sitemap index pointing at each of `sitemapUrls`. */
export function renderSitemapIndex(sitemapUrls: readonly string[]): string {
  const sitemaps = sitemapUrls.map((url) => `<sitemap>\n${tag("loc", url)}</sitemap>\n`);
  return `<?xml version="1.0" encoding="UTF-8"?>\n<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n${sitemaps.join("")}</sitemapindex>\n`;
}

/** A sitemap or sitemap index as the response to a crawler. */
export function sitemapResponse(xml: string): Response {
  return new Response(xml, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
