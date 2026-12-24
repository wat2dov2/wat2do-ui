import { createHash } from "node:crypto";
import type { School } from "@/shared/api/schools.api";
import { controlBox } from "@/shared/config/controlBox";
import { getSchoolPublicUrl } from "@/shared/constants/schools";
import { getSchoolColors, type SchoolColors } from "@/shared/lib/schoolBranding";
import { getSchoolCanonicalUrl, type SeoImage } from "@/shared/lib/seo";
import type { Event } from "@/shared/types";
import { hasActiveEventOccurrence } from "@/shared/utils/date";

/**
 * Where `src/app/og-image.png/route.tsx` draws a school's link preview. Each
 * school serves it from its own host, which is what picks the school, just as
 * it does for the event feed.
 */
const SCHOOL_SHARE_IMAGE_PATH = "/og-image.png";

/** Everything drawn on a school's link preview, in the school's language. */
export interface SchoolShareCard {
  colors: SchoolColors;
  schoolName: string;
  /** How many listed events have not ended, or what the feed offers when none. */
  eventsLine: string;
  /**
   * The day that count was true, since a preview stays in a chat long after it
   * was drawn (Tony, 2026-12-23); null when the card shows no count.
   */
  asOfLine: string | null;
  /** The school's own Wat2Do address. */
  siteLine: string;
}

function describeUpcomingEvents(count: number, language: School["language"]): string {
  if (count === 0) {
    return language === "fr" ? "Événements et clubs du campus" : "Campus events and clubs";
  }
  if (language === "fr") {
    return `${count} ${count === 1 ? "événement" : "événements"} à venir`;
  }
  return `${count} upcoming ${count === 1 ? "event" : "events"}`;
}

/** "As of Dec 23, 2026", on the school's own calendar and in its language. */
function describeAsOf(now: number, { timezone, language }: Pick<School, "timezone" | "language">): string {
  const french = language === "fr";
  const date = new Intl.DateTimeFormat(french ? "fr-CA" : "en-US", {
    timeZone: timezone,
    month: "short",
    day: "numeric",
    year: "numeric",
  }).format(now);
  // French writes the first of the month as an ordinal, which Intl does not.
  return french ? `En date du ${date.replace(/^1(?=\s)/, "1er")}` : `As of ${date}`;
}

/** The card for a school's event feed, as of `now`. */
export function buildSchoolShareCard(
  school: School,
  events: Event[],
  now: number,
): SchoolShareCard {
  const upcomingCount = events.filter((event) => hasActiveEventOccurrence(event, now)).length;
  return {
    colors: getSchoolColors(school),
    schoolName: school.name,
    eventsLine: describeUpcomingEvents(upcomingCount, school.language),
    asOfLine: upcomingCount === 0 ? null : describeAsOf(now, school),
    siteLine: getSchoolPublicUrl(school.slug),
  };
}

/**
 * The page metadata image for a school's card. Its URL carries a hash of what
 * the card draws, so link previews (and the CDN) fetch a new image exactly
 * when the card changes, at least daily with its date, and its alt text reads
 * out the card's own words.
 */
export function buildSchoolShareImage(school: string, card: SchoolShareCard): SeoImage {
  const version = createHash("sha256")
    .update(JSON.stringify(card))
    .digest("base64url")
    .slice(0, 12);
  return {
    url: `${getSchoolCanonicalUrl(school, SCHOOL_SHARE_IMAGE_PATH)}?v=${version}`,
    alt: [card.schoolName, card.eventsLine, card.asOfLine, "Wat2Do"].filter(Boolean).join(" · "),
    width: controlBox.socialPreviews.width,
    height: controlBox.socialPreviews.height,
    type: "image/png",
  };
}
