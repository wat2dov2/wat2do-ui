import { getClubDirectorySnapshot } from "@/features/clubs/api/clubDirectory.server";
import { isClubIndexable } from "@/features/clubs/lib/clubSeo";
import { getSchoolBrowseSnapshot } from "@/features/events/api/eventFeed.server";
import { isEventIndexable } from "@/features/events/lib/eventSeo";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { getPositionDirectorySnapshot } from "@/features/positions/api/positionDirectory.server";
import { getRequestSchool, getSchoolDirectory, isBrandRequest, isListedSchool } from "@/shared/api/schools.server";
import { clubPagePath, ROUTES } from "@/shared/constants/routes";
import { getBrandCanonicalUrl, getSchoolCanonicalUrl } from "@/shared/lib/seo";
import {
  BRAND_SITEMAP_PATH,
  renderSitemapIndex,
  renderUrlset,
  SITEMAP_PATH,
  sitemapResponse,
  type SitemapEntry,
} from "@/shared/lib/sitemaps";

export const dynamic = "force-dynamic";

function validLastModified(value: string | Date | null | undefined): Date | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isFinite(date.getTime()) ? date : undefined;
}

/**
 * The sitemaps of Wat2Do's own pages and of every live school's site. A
 * hidden school such as testu is not in the directory, so it is left out.
 */
async function sitemapIndexUrls(): Promise<string[]> {
  const schools = await getSchoolDirectory();
  return [
    getBrandCanonicalUrl(BRAND_SITEMAP_PATH),
    ...schools.map((school) => getSchoolCanonicalUrl(school.slug, SITEMAP_PATH)),
  ];
}

/** `school`'s landing page, its three lists, and its events and clubs worth a search result. */
async function schoolSitemapEntries(school: string): Promise<SitemapEntry[]> {
  const landingUrl = getSchoolCanonicalUrl(school, ROUTES.LANDING);
  const eventsUrl = getSchoolCanonicalUrl(school, ROUTES.EVENTS);

  try {
    const [snapshot, { items: clubs }, positions] = await Promise.all([
      getSchoolBrowseSnapshot(school),
      getClubDirectorySnapshot(school),
      getPositionDirectorySnapshot(school),
    ]);
    const eventEntries: SitemapEntry[] = snapshot.items
      .filter(isEventIndexable)
      .map((event) => ({
        url: getSchoolCanonicalUrl(school, eventPagePath(event.id)),
        lastModified: validLastModified(event.added_at),
        changeFrequency: "daily",
        priority: 0.8,
      }));
    const clubEntries: SitemapEntry[] = clubs
      .filter(isClubIndexable)
      .map((club) => ({
        url: getSchoolCanonicalUrl(school, clubPagePath(club.id)),
        changeFrequency: "weekly",
        priority: 0.6,
      }));

    return [
      { url: landingUrl, changeFrequency: "daily", priority: 1 },
      {
        url: eventsUrl,
        lastModified: validLastModified(snapshot.latest_added_event?.added_at),
        changeFrequency: "daily",
        priority: 1,
      },
      ...(clubs.length > 0
        ? [{ url: getSchoolCanonicalUrl(school, ROUTES.CLUBS), changeFrequency: "daily" as const, priority: 0.9 }]
        : []),
      ...(positions.total > 0
        ? [{ url: getSchoolCanonicalUrl(school, ROUTES.POSITIONS), changeFrequency: "daily" as const, priority: 0.8 }]
        : []),
      ...eventEntries,
      ...clubEntries,
    ];
  } catch (error) {
    console.error("School sitemap generation failed:", error);
    return [
      { url: landingUrl, changeFrequency: "daily", priority: 1 },
      { url: eventsUrl, changeFrequency: "daily", priority: 1 },
    ];
  }
}

/**
 * On Wat2Do's own address (wat2do.io), the sitemap index of every live
 * school's site and of Wat2Do's own pages; on a school's site, its sitemap.
 * An index that cannot read the directory answers 503, so a crawler comes
 * back for the whole index instead of keeping an empty one. A host with no
 * live school (made up, or hidden like testu) has no sitemap; when the
 * directory cannot be read, a school's site keeps its own, as its robots.txt
 * keeps naming it.
 */
export async function GET(): Promise<Response> {
  if (await isBrandRequest()) {
    try {
      return sitemapResponse(renderSitemapIndex(await sitemapIndexUrls()));
    } catch (error) {
      console.error("Sitemap index could not read the school directory:", error);
      return new Response("The sitemap index is unavailable right now.", { status: 503, headers: { "Retry-After": "3600" } });
    }
  }
  const school = await getRequestSchool();
  const listed = await isListedSchool(school).catch((error: unknown) => {
    console.error("Sitemap could not read the school directory:", error);
    return true;
  });
  if (!listed) return new Response("Not found", { status: 404 });
  return sitemapResponse(renderUrlset(await schoolSitemapEntries(school)));
}
