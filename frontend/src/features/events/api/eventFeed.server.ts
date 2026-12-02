import { readDiscoverySnapshot } from "@/shared/services/discoveryCache.server";
import { collectPaginatedPages } from "@/shared/lib/pagination";
import type { Event } from "@/shared/types";
import type { PaginatedEventsResponse } from "@/features/events/api/events.api";
import { orderClubEvents } from "@/features/events/lib/clubEventOrder";
import {
  buildEventFeedFirstScreen,
  type EventFeedFirstScreen,
} from "@/features/events/lib/eventFeedFirstScreen";
import {
  findPartnerEventBanner,
  hasPartnersAt,
  type PartnerEventBanner,
} from "@/features/events/lib/partnerEventBanner";
import {
  buildSchoolShareCard,
  buildSchoolShareImage,
} from "@/features/events/lib/schoolShareCard";
import type { School, SchoolSummary } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import { BRAND_SHARE_IMAGE, type SeoImage } from "@/shared/lib/seo";
import { lookupSchoolTimezone, resolveSchool } from "@/shared/constants/schools";
import { fetchServerSnapshot, getServerApiBaseUrl } from "@/shared/services/serverApi";
import { hasActiveEventOccurrence } from "@/shared/utils/date";

/** Public event detail shared by route metadata, initial HTML, and hydration. */
export async function getEventDetailSnapshot(eventId: number): Promise<Event | null> {
  const response = await fetchServerSnapshot(
    `${getServerApiBaseUrl()}/events/${encodeURIComponent(String(eventId))}`,
    { cache: "no-store" },
  );

  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(`Event detail request failed with status ${response.status}`);
  }

  return (await response.json()) as Event;
}

async function fetchEventsPage(
  school: string,
  page: number,
  fetchOptions: RequestInit,
  options: { clubId?: number; includePast?: boolean } = {},
): Promise<PaginatedEventsResponse> {
  const params = new URLSearchParams({
    page: String(page),
    page_size: String(controlBox.eventDiscovery.serverFeedPageSize),
    school,
  });
  if (options.clubId != null) {
    params.set("club_ids", String(options.clubId));
  }
  if (options.includePast) {
    params.set("include_past", "true");
  }
  const response = await fetchServerSnapshot(`${getServerApiBaseUrl()}/events/?${params.toString()}`, fetchOptions);

  if (!response.ok) {
    throw new Error(`Event feed request failed with status ${response.status}`);
  }

  return (await response.json()) as PaginatedEventsResponse;
}

/** Every event for one club, including history, for its public page. */
export async function getClubEventsSnapshot(
  clubId: number,
  school: string,
): Promise<Event[]> {
  const resolvedSchool = resolveSchool(school);
  const fetchOptions: RequestInit = { cache: "no-store" };
  const options = { clubId, includePast: true };
  const directory = await collectPaginatedPages((page) =>
    fetchEventsPage(resolvedSchool, page, fetchOptions, options),
  );
  return orderClubEvents(directory.items, Date.now());
}

export async function buildSchoolBrowseSnapshot(school: string): Promise<PaginatedEventsResponse> {
  const resolvedSchool = resolveSchool(school);
  const fetchOptions: RequestInit = { cache: "no-store" };
  return collectPaginatedPages((page) => fetchEventsPage(resolvedSchool, page, fetchOptions));
}

export async function getSchoolBrowseSnapshot(school: string) {
  const slug = resolveSchool(school);
  return readDiscoverySnapshot(slug, "events", () => buildSchoolBrowseSnapshot(slug));
}

/**
 * What the events page's HTML carries of a school's feed: its first screen as of
 * now. The browser fetches the complete feed from /api/discovery after the page
 * paints, so the page never ships every event just to show its first screen.
 */
export function getEventFeedFirstScreen(
  feed: PaginatedEventsResponse,
  school: string,
  schools: readonly SchoolSummary[],
): EventFeedFirstScreen {
  const schoolBySlug = new Map(schools.map((record) => [record.slug, record]));
  return buildEventFeedFirstScreen(
    feed,
    resolveSchool(school),
    (eventSchool) => lookupSchoolTimezone(schoolBySlug, eventSchool),
    Date.now(),
  );
}

/**
 * The link preview every page of a school's site shares: the school's card,
 * drawn from this feed, or Wat2Do's own card when the school or its feed
 * cannot be read.
 */
export async function getSchoolShareImage(school: School | null): Promise<SeoImage> {
  if (!school) return BRAND_SHARE_IMAGE;
  try {
    const feed = await getSchoolBrowseSnapshot(school.slug);
    return buildSchoolShareImage(
      school.slug,
      buildSchoolShareCard(school, feed.items, Date.now()),
    );
  } catch (error) {
    console.error("School share image feed fetch failed:", error);
    return BRAND_SHARE_IMAGE;
  }
}

/**
 * The partner event a school's banner promotes, drawn from this feed, or null
 * when none is due or the feed cannot be read. A school with no partner never
 * reads its feed for it.
 */
export async function getSchoolPartnerEventBanner(school: string): Promise<PartnerEventBanner | null> {
  if (!hasPartnersAt(school)) return null;
  try {
    const feed = await getSchoolBrowseSnapshot(school);
    return findPartnerEventBanner(feed.items, school, Date.now());
  } catch (error) {
    console.error("Partner event banner feed fetch failed:", error);
    return null;
  }
}

/** The login mosaic's posters: active events with a poster, one per title, from the same published feed and refresh lifecycle as Events. */
export async function getSchoolPreviewEvents(school: string): Promise<Event[]> {
  const snapshot = await getSchoolBrowseSnapshot(school);
  const now = Date.now();
  const seenTitles = new Set<string>();
  const previewEvents: Event[] = [];
  for (const event of snapshot.items) {
    if (
      !event.source_image_url
      || seenTitles.has(event.title)
      || !hasActiveEventOccurrence(event, now)
    ) continue;
    seenTitles.add(event.title);
    previewEvents.push(event);
    if (previewEvents.length === controlBox.eventDiscovery.previewEventCount) break;
  }
  return previewEvents;
}
