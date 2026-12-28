import { readDiscoverySnapshot } from "@/shared/services/discoveryCache.server";
import { fetchServerSnapshot, getServerApiBaseUrl } from "@/shared/services/serverApi";

/** What Wat2Do has captured since it began, across every school. */
export interface SiteTotals {
  /** Every event with a date, past ones included. */
  events: number;
  /** Clubs and campus groups that have hosted or co-hosted an event. */
  groups: number;
}

/** How many items a public list holds, read from its smallest page. */
async function fetchListTotal(path: string, filters: Record<string, string>): Promise<number> {
  const params = new URLSearchParams({ ...filters, page_size: "1" });
  const response = await fetchServerSnapshot(`${getServerApiBaseUrl()}${path}?${params}`, { cache: "no-store" });
  if (!response.ok) throw new Error(`Site totals request failed with status ${response.status}`);
  const { total } = (await response.json()) as { total: number };
  // An empty list is a source gone wrong, so it keeps the last good totals instead of publishing "0 events".
  if (!total) throw new Error(`Site totals request found nothing in ${path}`);
  return total;
}

export async function buildSiteTotalsSnapshot(): Promise<SiteTotals> {
  const [events, groups] = await Promise.all([
    fetchListTotal("/events/", { include_past: "true" }),
    fetchListTotal("/clubs/", { min_events: "1" }),
  ]);
  return { events, groups };
}

/** The site's totals, or none when they cannot be read, for a page that still renders without them. */
export async function getSiteTotalsOrNone(): Promise<SiteTotals | null> {
  return readDiscoverySnapshot("_global", "site-totals", buildSiteTotalsSnapshot).catch((error: unknown) => {
    console.error("Site totals fetch failed:", error);
    return null;
  });
}
