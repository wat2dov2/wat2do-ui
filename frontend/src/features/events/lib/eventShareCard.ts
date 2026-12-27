import type { SchoolSummary } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import { buildEventShareUrl, eventPagePath } from "@/features/events/lib/eventUrls";
import { describeEventWhen, type EventShareWhen } from "@/features/events/lib/eventShareWhen";
import { shareImageVersion } from "@/features/events/lib/shareImage";
import { getSchoolColors, type SchoolColors } from "@/shared/lib/schoolBranding";
import type { SeoImage } from "@/shared/lib/seo";
import type { Event } from "@/shared/types";
import { isUnannouncedLocation } from "@/shared/utils/event";

/** What an event's shared pictures need of its school. */
export type EventShareSchool = Pick<SchoolSummary, "slug" | "primary_color" | "secondary_color" | "timezone" | "language">;

/** Everything drawn on an event's link preview and story picture, in its school's language. */
export interface EventShareCard {
  colors: SchoolColors;
  posterUrl: string | null;
  /** The poster's print leans one way for every other event, so a feed of them looks pinned up by hand. */
  leansLeft: boolean;
  /** "Cancelled", when it is. */
  cancelled: string | null;
  date: Pick<EventShareWhen, "day" | "beside"> | null;
  title: string;
  /** The building or venue, without its street or room. */
  place: string | null;
  host: string | null;
}

/** How an event's story can look, in the order the share window turns them: its poster small under a title that fills the screen, as a print on a wall, or as the whole screen. */
export const EVENT_STORY_LOOKS = ["title", "print", "poster"] as const;
export type EventStoryLook = (typeof EVENT_STORY_LOOKS)[number];

/** The pictures made of an event: its link's preview, and a story in each look. */
export type EventSharePicture = "link" | EventStoryLook;

export const CANCELLED_LABEL: Record<SchoolSummary["language"], string> = { en: "Cancelled", fr: "Annulé" };

/** `language` as shared dates and times are written in it: French as in Québec, where its schools are ("12 h 45"). */
export function eventShareLocale(language: string): string {
  return language === "fr" ? "fr-CA" : language;
}

/** An event's card, as of `now`. */
export function buildEventShareCard(event: Event, school: EventShareSchool, now: Date = new Date()): EventShareCard {
  const when = describeEventWhen(event, school.timezone, eventShareLocale(school.language), now);
  const place = event.location?.split(",")[0].trim();
  return {
    colors: getSchoolColors(school),
    posterUrl: event.source_image_url ?? null,
    leansLeft: event.id % 2 === 1,
    cancelled: event.cancelled ? CANCELLED_LABEL[school.language] : null,
    date: when && { day: when.day, beside: when.beside },
    title: event.title.trim(),
    place: place && !isUnannouncedLocation(place) ? place : null,
    host: event.club?.trim() || null,
  };
}

/** The looks an event's story comes in; without a poster, all of them are the same one. */
export function eventStoryLooks({ posterUrl }: EventShareCard): readonly EventStoryLook[] {
  return posterUrl ? EVENT_STORY_LOOKS : ["title"];
}

/** Where a picture of an event is served, on any host: its page's path, and the version of what it draws. */
export function eventSharePicturePath(eventId: number, card: EventShareCard, picture: EventSharePicture): string {
  const version = `v=${shareImageVersion(card)}`;
  return `${eventPagePath(eventId)}/${picture === "link" ? `share.jpg?${version}` : `story.jpg?look=${picture}&${version}`}`;
}

/** An event page's metadata image: its card on its school's own host, whose alt text reads out the card's words. */
export function buildEventShareImage(event: Event, school: EventShareSchool, now?: Date): SeoImage {
  const card = buildEventShareCard(event, school, now);
  const when = describeEventWhen(event, school.timezone, eventShareLocale(school.language), now)?.line;
  return {
    url: new URL(eventSharePicturePath(event.id, card, "link"), buildEventShareUrl(event)).toString(),
    alt: [card.title, card.cancelled, when, card.place, card.host].filter(Boolean).join(" · "),
    width: controlBox.socialPreviews.width,
    height: controlBox.socialPreviews.height,
    type: "image/jpeg",
  };
}
