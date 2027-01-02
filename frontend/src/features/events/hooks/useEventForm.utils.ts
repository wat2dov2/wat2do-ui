import type { EventPoster } from "@/shared/services/uploadService";
import type { EventFormData } from "@/shared/types";

import { toLocalDateTimeInput } from "@/shared/utils/date";
import { NO_EVENT_TICKETS, isUnannouncedLocation, isVirtualLocation } from "@/shared/utils/event";

/**
 * Where the map looks for a location typed into the form: the place as typed,
 * or nothing for an online event or a venue still to be announced.
 */
export function mapLocationFor(location: string): string {
  const place = location.trim();
  return place && !isVirtualLocation(place) && !isUnannouncedLocation(place) ? place : "";
}

/**
 * The form with a new location typed in. The map follows the new place,
 * except back at the saved venue, whose saved map location is kept.
 */
export function withLocation(
  formData: EventFormData,
  location: string,
  saved?: Pick<EventFormData, "location" | "map_location">,
): EventFormData {
  const savedVenue = saved !== undefined && location.trim() === saved.location.trim();
  return { ...formData, location, map_location: savedVenue ? saved.map_location : mapLocationFor(location) };
}

/**
 * The form's fields as an event's poster has them. A poster read so far says
 * nothing yet about the date, and one read to its end without a date leaves
 * none: the hour a new form starts with is nobody's answer.
 */
export function eventPosterFields(poster: EventPoster, complete: boolean): Partial<EventFormData> {
  const occurrences = (poster.occurrences ?? []).map(({ dtstart_local = "", dtend_local = "" }) => ({
    dtstart_local, dtend_local, tickets: true,
  }));
  const fields: Partial<EventFormData> = {
    title: poster.title ?? "",
    description: poster.description ?? "",
    location: poster.location ?? "",
    category: poster.category ?? "",
    price: poster.price ?? 0,
    food: poster.food ?? [],
    registration: poster.registration ?? false,
  };
  if (poster.club_id != null) fields.club_id = poster.club_id;
  if (occurrences.length) fields.occurrences = occurrences;
  else if (complete) fields.occurrences = [{ dtstart_local: "", dtend_local: "", tickets: true }];
  return fields;
}

/** New events start at the next local hour. */
export function getEventFormDefaults(timeZone: string): EventFormData {
  const nextHour = new Date(Math.ceil((Date.now() + 1) / 3_600_000) * 3_600_000);
  return {
    timeZone,
    club_id: null,
    title: "",
    description: "",
    occurrences: [{ dtstart_local: toLocalDateTimeInput(nextHour, timeZone), dtend_local: "", tickets: true }],
    location: "",
    map_location: "",
    category: "",
    price: 0,
    food: [],
    registration: false,
    source_url: null,
    source_image_url: null,
    tickets: NO_EVENT_TICKETS,
  };
}
