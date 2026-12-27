import { QP } from "@/shared/constants/queryParams";
import { getSchoolCanonicalUrl } from "@/shared/lib/seo";
import type { Event } from "@/shared/types";

/** Path of the dedicated event page. */
export function eventPagePath(eventId: number): string {
  return `/events/${eventId}`;
}

/** The event page's address on its school's own site, wherever it is shared from: every other host only sends people on. */
export function buildEventShareUrl(event: Pick<Event, "id" | "school">): string {
  return getSchoolCanonicalUrl(event.school ?? "", eventPagePath(event.id));
}

/** The event's page with its share window open, for the phone that scans it (`useShareWindow` opens it). */
export function eventShareWindowUrl(shareUrl: string): string {
  return `${shareUrl}?${QP.SHARE}=1`;
}
