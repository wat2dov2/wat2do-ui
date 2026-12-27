import type { ApiEventTicketingResponse } from "@/shared/generated";
import type { Event, EventFormData, EventFormOccurrence, EventFormTickets } from "@/shared/types";
import { getDefaultEventCategory } from "@/shared/data/eventCategories";
import { getRecencyBadge, toLocalDateTimeInput } from "@/shared/utils/date";
import type { TFunction } from "i18next";
import type { CardBadge } from "@/shared/ui/event-card-content";
import { Ticket, Utensils, X } from "lucide-react";
import { translateFood, translateFoods } from "@/shared/utils/foodTranslation";

/** On event artwork attendance wins over featured, featured over new, and new over recently updated. */
export function getEventImageStatus(
  event: Pick<Event, "featured" | "announced_at" | "added_at" | "last_source_changed_at">,
  isGoing: boolean,
  currentDate: Date = new Date(),
) {
  if (isGoing) return "going";
  if (event.featured) return "featured";
  return getRecencyBadge({ announcedAt: event.announced_at, addedAt: event.added_at, updatedAt: event.last_source_changed_at }, currentDate);
}

/** Shared badge content for cards, previews, and published artwork. */
export function computeEventBadges(
  event: Pick<Partial<Event>, "price" | "food" | "registration" | "cancelled">,
  t: TFunction,
): CardBadge[] {
  const badges: CardBadge[] = [];
  if (event.cancelled) badges.push({ text: t("common.cancelled"), size: "sm", icon: X });
  if (event.price != null && event.price > 0) {
    const price = `$${event.price}`;
    badges.push({ text: price, tooltip: t("common.price", { price }), size: "lg" });
  }
  // Food and registration show as icons on cards; the text stays their label (and the slides' text),
  // and a tap on the card's badge says what it means: the event's food, as its page lists it.
  if (event.food?.length) badges.push({ text: translateFood(event.food[0], t), tooltip: translateFoods(event.food, t), size: "lg", icon: Utensils, iconOnly: true });
  if (event.registration) badges.push({ text: t("common.registration"), tooltip: t("common.registrationRequired"), size: "lg", icon: Ticket, iconOnly: true, mark: "!" });
  return badges;
}

/**
 * Event Utilities
 * Handles event data transformations
 */

/**
 * Normalize an event's category to a value we can show in selects/badges.
 * Prefers explicit category; falls back to default.
 */
export function getEventCategory(event: Pick<Event, "category">): string {
  return event.category || getDefaultEventCategory();
}

/**
 * A networking opportunity: an event employers come to (the feed's Employers
 * on campus flag), or one in the Business category, which business clubs run.
 * The same rule chooses the landing hero mosaic's networking posters
 * (scripts/build-event-mosaic.mjs).
 */
export function isNetworkingEvent(event: Pick<Event, "employers_on_campus" | "category">): boolean {
  return event.employers_on_campus === true || event.category === "Business";
}

function eventOccurrencesToFormOccurrences(
  event: Event,
  timeZone: string,
  ticketing: ApiEventTicketingResponse | null,
): EventFormOccurrence[] {
  const ticketed = new Set(ticketing?.dates.map((date) => date.event_date_id));
  return (event.occurrences ?? []).map((occurrence) => ({
    id: occurrence.id,
    original: { dtstart_utc: occurrence.dtstart_utc, dtend_utc: occurrence.dtend_utc },
    dtstart_local: toLocalDateTimeInput(occurrence.dtstart_utc, timeZone),
    dtend_local: occurrence.dtend_utc ? toLocalDateTimeInput(occurrence.dtend_utc, timeZone) : "",
    // Turning tickets on offers every date until the club unticks one.
    tickets: ticketing ? ticketed.has(occurrence.id) : true,
  }));
}

/** No tickets: what a new event's form starts with. */
export const NO_EVENT_TICKETS: EventFormTickets = {
  enabled: false,
  releases: [],
};

function eventTicketsToForm(
  ticketing: ApiEventTicketingResponse | null,
  timeZone: string,
): EventFormTickets {
  if (!ticketing) return NO_EVENT_TICKETS;
  return {
    enabled: true,
    releases: ticketing.releases.map((release) => ({
      id: release.id,
      on_sale_local: toLocalDateTimeInput(release.on_sale_at, timeZone),
      quantity: release.quantity ? String(release.quantity) : "",
      price: release.price_cents > 0 ? (release.price_cents / 100).toFixed(2) : "",
    })),
  };
}

/**
 * Convert Event to EventFormData for edit mode, with its tickets when it has
 * them (`ticketing` is null without).
 */
export function eventToFormData(
  event: Event,
  timeZone: string,
  ticketing: ApiEventTicketingResponse | null,
): EventFormData {
  return {
    timeZone,
    club_id: event.club_id ?? null,
    title: event.title,
    description: event.description || "",
    occurrences: eventOccurrencesToFormOccurrences(event, timeZone, ticketing),
    location: event.location ?? "",
    map_location: event.map_location ?? "",
    category: getEventCategory(event),
    price: event.price ?? 0,
    food: event.food || [],
    registration: event.registration ?? false,
    source_image_url: event.source_image_url ?? null,
    tickets: eventTicketsToForm(ticketing, timeZone),
  };
}

/** The clubs hosting the event: its own club, then its cohosts. */
export function eventHostClubIds(event: Pick<Event, "club_id" | "cohosts">): number[] {
  const cohostIds = (event.cohosts ?? []).map((club) => club.id);
  return event.club_id == null ? cohostIds : [event.club_id, ...cohostIds];
}

/**
 * Whether one of these clubs hosts the event, as its club or a cohost. Given
 * the clubs whose team someone is on, it says whether they help run it.
 */
export function clubsHostEvent(
  clubs: readonly { id: number }[],
  event: Pick<Event, "club_id" | "cohosts">,
): boolean {
  const hosts = eventHostClubIds(event);
  return clubs.some((club) => hosts.includes(club.id));
}

export function getUniqueEvents(events: Event[]): Event[] {
  const seen = new Set<number>();
  return events.filter((event) => {
    if (seen.has(event.id)) {
      return false;
    }
    seen.add(event.id);
    return true;
  });
}

/**
 * Category translation keys.
 * Matches onboarding "What kind of events are you into?" (EVENT_CATEGORIES).
 */
const CATEGORY_TRANSLATION_KEYS: Record<string, string> = {
  "Arts & Culture": "categories.artsAndCulture",
  "Academics & Science": "categories.academicsAndScience",
  Business: "categories.business",
  "Community Service": "categories.communityService",
  Environment: "categories.environment",
  "Games & Recreation": "categories.gamesAndRecreation",
  Health: "categories.health",
  "Media & Web": "categories.mediaAndWeb",
  "Politics & Advocacy": "categories.politicsAndAdvocacy",
  "Religion & Spirituality": "categories.religionAndSpirituality",
};

/**
 * Translate category names to localized strings.
 * Options source of truth: `shared/data/eventCategories.ts`.
 */
export function translateCategory(category: string, t: (key: string) => string): string {
  if (!category) return t("navigation.events");
  const key = CATEGORY_TRANSLATION_KEYS[category];
  if (key) return t(key);
  return category;
}

/** Extract a supplied numbered street address (without its unit) without treating campus room numbers as addresses. */
export function getEventStreetAddress(location: string): string | null {
  const streetAddress = /^\d{1,6}[a-z]?(?:-\d{1,6}[a-z]?)?\s+(?:(?:rue|chemin|chem\.?|boulevard|boul\.?|blvd\.?|avenue|ave\.?|av\.?)\s+[\p{L}\p{N}.'’-]+(?:\s+[\p{L}\p{N}.'’-]+)*|broadway|[\p{L}\p{N}.'’-]+(?:\s+[\p{L}\p{N}.'’-]+)*\s+(?:street|st\.?|avenue|ave\.?|road|rd\.?|boulevard|blvd\.?|drive|dr\.?|lane|ln\.?|crescent|cres\.?|way|court|ct\.?|place|pl\.?|terrace|ter\.?|trail|trl\.?|highway|hwy\.?|parkway|pkwy\.?|circle|cir\.?|square|sq\.?|private|pvt\.?|prvt\.?|mall|plaza|quay|gate|hill|row|walk))(?:\s+(?:northwest|northeast|southwest|southeast|north|south|east|west|nord|sud|est|ouest|nw|ne|sw|se|n|s|e|w|o))?$/iu;
  return location.split(/[,;|]|\s+\/\s+/)
    .map(part => part.trim().replace(/\s*\([^)]*\)$/, "").replace(/\s+(?:unit|suite|ste\.?|apt\.?)\s*[\w-]+$|\s*#\s*[\w-]+$/i, ""))
    .find(part => streetAddress.test(part)) ?? null;
}

/** True when a location only says that the venue is still to come. */
export function isUnannouncedLocation(location: string): boolean {
  return /\b(?:tba|tbd)\b|to be (?:announced|determined|confirmed)|after registration/i.test(location);
}

/** True when a location string refers to an online / virtual venue. */
export function isVirtualLocation(location: string): boolean {
  const normalized = location.trim().toLowerCase();
  if (!normalized) return false;

  return (
    normalized.includes("virtual") ||
    normalized.includes("zoom") ||
    normalized.includes("google meet") ||
    normalized.includes("online")
  );
}
