import { getEventStreetAddress, isVirtualLocation } from "@/shared/utils/event";
import { daysWithoutHour, isActiveOrUpcomingOccurrence, toZonedIsoString, type Occurrence } from "@/shared/utils/date";
import { projectToWorld } from "@/features/events/lib/campusWorldGeometry";
import { eventPagePath } from "@/features/events/lib/eventUrls";
import { buildingTable } from "@/shared/campus/buildingTables.server";
import { campusAddress, type CampusAddress } from "@/shared/campus/campusAddresses";
import { campusCenter } from "@/shared/campus/campusLocations";
import { buildingResolver, registerBuildingTable } from "@/shared/lib/campusBuildings";
import { controlBox } from "@/shared/config/controlBox";
import { clubPagePath } from "@/shared/constants/routes";
import { buildRecordPageCopy, getSchoolCanonicalUrl, type RecordFacts } from "@/shared/lib/seo";
import type { School } from "@/shared/api/schools.api";
import type { Event } from "@/shared/types";

/**
 * Text saying an event is not open to every student at its school. Google
 * lists only events the public can attend, so these get no Event markup;
 * club events count as open unless they say otherwise, and "students only"
 * still counts as open.
 */
const RESTRICTED_ATTENDANCE_PATTERN =
  /(?<![\p{L}\p{N}])(?:invit(?:ation|e)[ -]only|by invitation|members?[ -]only|staff[ -]only|faculty[ -]only|private (?:event|meeting|location)|closed event|réservée? aux membres|membres seulement|sur invitation|[éè]v[éè]nement privé)(?![\p{L}\p{N}])/iu;
/** "ON", "Ontario", "CA 94720" or "Quebec H2T 1C1": a region, then perhaps its postal code. */
const REGION_AND_POSTAL_CODE_PATTERN =
  /^(\p{L}[\p{L} ]*?)(?:\s+([A-Za-z]\d[A-Za-z] ?\d[A-Za-z]\d|\d{5}(?:-\d{4})?))?$/u;
const POSTAL_CODE_PATTERN = /^(?:[A-Za-z]\d[A-Za-z] ?\d[A-Za-z]\d|\d{5}(?:-\d{4})?)$/;
/** A location part naming the university, not the city (the map location worker's `CAMPUS`). */
const CAMPUS_PART_PATTERN = /universit|college|campus|polytechni/i;
const PROVINCE_CODES = new Set(["AB", "BC", "MB", "NB", "NL", "NS", "NT", "NU", "ON", "PE", "QC", "SK", "YT"]);
const PROVINCE_CODES_BY_NAME: Readonly<Record<string, string>> = {
  alberta: "AB",
  "british columbia": "BC",
  manitoba: "MB",
  "new brunswick": "NB",
  "newfoundland and labrador": "NL",
  "nova scotia": "NS",
  ontario: "ON",
  "prince edward island": "PE",
  quebec: "QC",
  québec: "QC",
  saskatchewan: "SK",
};
const STATE_CODES = new Set(
  "AL AK AZ AR CA CO CT DE DC FL GA HI ID IL IN IA KS KY LA ME MD MA MI MN MS MO MT NE NV NH NJ NM NY NC ND OH OK OR PA RI SC SD TN TX UT VT VA WA WV WI WY".split(" "),
);
const CURRENCY_BY_COUNTRY: Readonly<Record<CampusAddress["addressCountry"], string>> = {
  CA: "CAD",
  US: "USD",
};

interface StructuredLocation {
  placeName: string;
  streetAddress: string;
  addressLocality: string;
  addressRegion: string;
  postalCode?: string;
  addressCountry: CampusAddress["addressCountry"];
}

/** The school an event's markup is for: its site, name, language and clock. */
type StructuredDataSchool = Pick<School, "slug" | "name" | "language" | "timezone">;

function isHttpUrl(value: string | null | undefined): value is string {
  if (!value) return false;
  try {
    const url = new URL(value);
    return url.protocol === "http:" || url.protocol === "https:";
  } catch {
    return false;
  }
}

export function isEventIndexable(event: Event): boolean {
  const hasOccurrence = (event.occurrences ?? []).some((occurrence) =>
    Number.isFinite(new Date(occurrence.dtstart_utc).getTime()),
  );
  const hasUsefulContext = Boolean(
    event.location?.trim() ||
      event.club?.trim() ||
      event.description?.trim(),
  );
  return Boolean(
    event.title.trim() && event.school?.trim() && hasOccurrence && hasUsefulContext,
  );
}

/** What an event's page copy is made of: its title, its place and host club, and its own description. */
export function eventRecordFacts(event: Event): RecordFacts {
  return {
    name: event.title,
    details: [event.location, event.club]
      .map((value) => value?.trim())
      .filter((value): value is string => Boolean(value)),
    description: event.description,
  };
}

/** A province or state's two-letter code and the country it is in, from its code or (in Canada) its name. */
function regionOf(text: string): { code: string; country: CampusAddress["addressCountry"] } | null {
  const code = PROVINCE_CODES_BY_NAME[text.toLocaleLowerCase()] ?? text;
  if (PROVINCE_CODES.has(code)) return { code, country: "CA" };
  if (STATE_CODES.has(code)) return { code, country: "US" };
  return null;
}

/**
 * The street address a location spells out ("Venue, University of Waterloo,
 * 200 University Ave W, Waterloo, ON N2L 3G1"), read the way the map location
 * worker reads it (`rust/src/map_locations.rs`): the last part after the street
 * that names a province or state is the region (Québec City is "Québec, QC"),
 * the last other part before it is the city, and parts naming a university,
 * college or campus are skipped.
 */
function parseStructuredLocation(location: string): StructuredLocation | null {
  const parts = location
    .split(/[,;|]/)
    .map((part) => part.replace(/\s*\([^)]*\)/g, "").trim())
    .filter(Boolean);
  const streetAddress = getEventStreetAddress(location);
  if (!streetAddress) return null;
  const streetIndex = parts.findIndex((part) => part.startsWith(streetAddress));
  if (streetIndex < 0) return null;

  const after = parts.slice(streetIndex + 1);
  const regionIndex = after.findLastIndex((part) => {
    const match = REGION_AND_POSTAL_CODE_PATTERN.exec(part);
    return match !== null && regionOf(match[1]) !== null;
  });
  if (regionIndex < 0) return null;
  const [, regionText, regionPostalCode] = REGION_AND_POSTAL_CODE_PATTERN.exec(after[regionIndex])!;
  const region = regionOf(regionText)!;
  const addressLocality = after
    .slice(0, regionIndex)
    .filter((part) => !CAMPUS_PART_PATTERN.test(part))
    .at(-1);
  if (!addressLocality) return null;
  const postalCode = regionPostalCode ?? after.slice(regionIndex + 1).find((part) => POSTAL_CODE_PATTERN.test(part));
  return {
    placeName: parts.slice(0, streetIndex).join(", ") || parts[streetIndex],
    streetAddress,
    addressLocality,
    addressRegion: region.code,
    ...(postalCode ? { postalCode } : {}),
    addressCountry: region.country,
  };
}

/**
 * Whether an event whose place gives no street address is on its school's
 * campus, so the campus address can stand for it: its geocoded point lies near
 * the campus centre the map uses, or, never geocoded, its place names the
 * school or one of the school's buildings. A geocoded point decides alone, so
 * an off-campus venue the text ties to the school stays off campus.
 */
function isOnCampus(event: Event, venues: readonly string[], school: StructuredDataSchool): boolean {
  const center = campusCenter(school.slug);
  if (event.map_coordinates && center) {
    const [longitude, latitude] = event.map_coordinates;
    const metresAway = Math.hypot(...projectToWorld(latitude, longitude, [center[1], center[0]]));
    return metresAway <= controlBox.socialPreviews.eventStructuredDataCampusRadiusMetres;
  }
  registerBuildingTable(school.slug, buildingTable(school.slug));
  const buildings = buildingResolver(school.slug);
  const schoolName = school.name.toLocaleLowerCase();
  return venues.some(
    (venue) => venue.toLocaleLowerCase().includes(schoolName) || Boolean(buildings?.resolve(venue)),
  );
}

/**
 * Where the event is, as a schema.org Place: the venue as the page shows it,
 * at the street address its map location or location gives, else at its
 * school's main campus when it is on campus. Null when it names no place, an
 * online one, or one off campus without an address.
 */
function eventPlace(event: Event, school: StructuredDataSchool): Record<string, unknown> | null {
  const venues = [event.map_location, event.location]
    .map((value) => value?.trim() ?? "")
    .filter(Boolean);
  if (venues.length === 0 || venues.some(isVirtualLocation)) return null;

  const campus = campusAddress(school.slug);
  const parsed = venues.map(parseStructuredLocation).find((location) => location !== null);
  const address = parsed ?? (campus && isOnCampus(event, venues, school) ? campus : null);
  if (!address) return null;
  return {
    "@type": "Place",
    name: event.location?.trim() || parsed?.placeName || venues[0],
    address: {
      "@type": "PostalAddress",
      streetAddress: address.streetAddress,
      addressLocality: address.addressLocality,
      addressRegion: address.addressRegion,
      ...(address.postalCode ? { postalCode: address.postalCode } : {}),
      addressCountry: address.addressCountry,
    },
  };
}

/** The event's dates still to come or under way, soonest first, as many as one page marks up. */
function upcomingOccurrences(event: Event, nowMilliseconds: number): Occurrence[] {
  const occurrences: readonly Occurrence[] = event.occurrences ?? [];
  return occurrences
    .filter((occurrence) => isActiveOrUpcomingOccurrence(occurrence, nowMilliseconds))
    .sort((first, second) => Date.parse(first.dtstart_utc) - Date.parse(second.dtstart_utc))
    .slice(0, controlBox.socialPreviews.eventStructuredDataMaxDates);
}

function isOpenToItsCampus(event: Event): boolean {
  const text = [event.title, event.description, event.location, event.map_location].join(" ");
  return !RESTRICTED_ATTENDANCE_PATTERN.test(text);
}

/** What a ticket costs, when the price is known: tickets are taken on the event's own page. */
function eventOffer(event: Event, school: string, canonicalUrl: string): Record<string, unknown> | null {
  const country = campusAddress(school)?.addressCountry;
  if (event.price == null || !country) return null;
  return {
    "@type": "Offer",
    price: event.price,
    priceCurrency: CURRENCY_BY_COUNTRY[country],
    availability: "https://schema.org/InStock",
    url: canonicalUrl,
  };
}

function eventOrganizer(event: Event, school: string): Record<string, unknown> | null {
  const name = event.club?.trim();
  if (!name) return null;
  return {
    "@type": "Organization",
    name,
    ...(event.club_id ? { url: getSchoolCanonicalUrl(school, clubPagePath(event.club_id)) } : {}),
  };
}

/** A date's start and end: instants, or calendar days when nobody gave an hour. */
function structuredDates(occurrence: Occurrence, timeZone: string): { startDate: string; endDate?: string } {
  const days = daysWithoutHour(occurrence, timeZone);
  const { dtstart_utc: start, dtend_utc: end } = occurrence;
  return {
    startDate: days?.first ?? toZonedIsoString(start, timeZone),
    ...(end ? { endDate: days?.last ?? toZonedIsoString(end, timeZone) } : {}),
  };
}

/**
 * Google's Event markup for an event page: one Event for each date still to
 * come (at most the control box's count), or null when the event is not
 * eligible. Eligible means listed, in person at a place with an address (its
 * own, else its campus's), with a date to come, and not restricted to members,
 * invitees, staff or faculty.
 */
export function buildEventStructuredData(
  event: Event,
  school: StructuredDataSchool,
  nowMilliseconds = Date.now(),
): Record<string, unknown> | null {
  const occurrences = upcomingOccurrences(event, nowMilliseconds);
  const location = eventPlace(event, school);
  if (!isEventIndexable(event) || occurrences.length === 0 || !location || !isOpenToItsCampus(event)) {
    return null;
  }

  const canonicalUrl = getSchoolCanonicalUrl(school.slug, eventPagePath(event.id));
  const offer = eventOffer(event, school.slug, canonicalUrl);
  const organizer = eventOrganizer(event, school.slug);
  const details = {
    "@type": "Event",
    name: event.title,
    description: buildRecordPageCopy("event", eventRecordFacts(event), school.slug, school).summary,
    url: canonicalUrl,
    ...(isHttpUrl(event.source_image_url) ? { image: [event.source_image_url] } : {}),
    eventStatus: event.cancelled
      ? "https://schema.org/EventCancelled"
      : "https://schema.org/EventScheduled",
    eventAttendanceMode: "https://schema.org/OfflineEventAttendanceMode",
    location,
    ...(organizer ? { organizer } : {}),
    ...(offer ? { offers: offer } : {}),
  };
  return {
    "@context": "https://schema.org",
    "@graph": occurrences.map((occurrence) => ({
      ...details,
      ...structuredDates(occurrence, school.timezone),
    })),
  };
}
