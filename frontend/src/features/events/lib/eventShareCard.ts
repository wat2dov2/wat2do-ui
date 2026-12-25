import type { SchoolSummary } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import { buildEventShareUrl, eventPagePath } from "@/features/events/lib/eventUrls";
import { describeEventWhen } from "@/features/events/lib/eventShareWhen";
import { shareImageVersion } from "@/features/events/lib/shareImage";
import { getSchoolPublicUrl } from "@/shared/constants/schools";
import { getSchoolColors, type SchoolColors } from "@/shared/lib/schoolBranding";
import type { SeoImage } from "@/shared/lib/seo";
import type { Event } from "@/shared/types";

/** What an event's shared pictures need of its school. */
export type EventShareSchool = Pick<SchoolSummary, "slug" | "primary_color" | "secondary_color" | "timezone" | "language">;

/** Everything drawn on an event's link preview and story picture, in its school's language. */
export interface EventShareCard {
  colors: SchoolColors;
  posterUrl: string | null;
  cancelled: boolean;
  /** The day in large type, or that the event is cancelled. */
  headline: string | null;
  /** The weekday and time, or the whole date when the headline says it is cancelled. */
  detail: string | null;
  /** "+4 dates", after the detail, for an event that comes back. */
  moreDates: string | null;
  title: string;
  place: string | null;
  host: { name: string; logoUrl: string | null } | null;
  /** The school's own Wat2Do address. */
  siteLine: string;
}

/** The pictures made of an event, by the file its page serves each as. */
export type EventSharePicture = "share.jpg" | "story.jpg";

export const CANCELLED_LABEL: Record<SchoolSummary["language"], string> = { en: "Cancelled", fr: "Annulé" };

/** The locale an event's shared words are in: its school's language, as it is written there. */
export function eventShareLocale(school: Pick<SchoolSummary, "language"> | null): string {
  return school?.language === "fr" ? "fr-CA" : "en-US";
}

/** An event's card, as of `now`. */
export function buildEventShareCard(event: Event, school: EventShareSchool, now: Date = new Date()): EventShareCard {
  const when = describeEventWhen(event, school.timezone, eventShareLocale(school), now);
  const host = event.club?.trim();
  const cancelled = event.cancelled ?? false;
  return {
    colors: getSchoolColors(school),
    posterUrl: event.source_image_url ?? null,
    cancelled,
    headline: cancelled ? CANCELLED_LABEL[school.language] : when?.day ?? null,
    detail: (cancelled ? when?.line : when?.detail) ?? null,
    // The same words in English and French.
    moreDates: when?.moreDates && !cancelled ? `+${when.moreDates} ${when.moreDates === 1 ? "date" : "dates"}` : null,
    title: event.title.trim(),
    place: event.location?.trim() || null,
    host: host ? { name: host, logoUrl: event.club_logo_url ?? null } : null,
    siteLine: getSchoolPublicUrl(school.slug),
  };
}

/** Where a picture of an event is served, on any host: its page's path, and the version of what it draws. */
export function eventSharePicturePath(eventId: number, card: EventShareCard, picture: EventSharePicture): string {
  return `${eventPagePath(eventId)}/${picture}?v=${shareImageVersion(card)}`;
}

/** An event page's metadata image: its card on its school's own host, whose alt text reads out the card's words. */
export function buildEventShareImage(event: Event, school: EventShareSchool, now?: Date): SeoImage {
  const card = buildEventShareCard(event, school, now);
  return {
    url: new URL(eventSharePicturePath(event.id, card, "share.jpg"), buildEventShareUrl(event)).toString(),
    alt: [card.title, card.headline, card.detail, card.place, card.host?.name].filter(Boolean).join(" · "),
    width: controlBox.socialPreviews.width,
    height: controlBox.socialPreviews.height,
    type: "image/jpeg",
  };
}
