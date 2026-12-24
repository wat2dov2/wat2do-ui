import type { ApiCampusCalendarEvent } from "@/shared/generated";
import type { Event } from "@/shared/types";

/**
 * A department calendar's event as the cards and the drawer show it: its host
 * named with no club behind it. Without a poster it gets a drawn cover
 * (`CampusEventCover`). Its id is the calendar's own made negative, so it is
 * never taken for a saved event's.
 */
export function campusCalendarEvent(event: ApiCampusCalendarEvent, school: string): Event {
  const id = -event.id;
  return {
    id,
    campus_calendar: true,
    school,
    title: event.title,
    description: event.description,
    location: event.location,
    map_location: null,
    occurrences: event.occurrences.map((occurrence, index) => ({ id: `campus-${event.id}-${index}`, ...occurrence })),
    price: null,
    food: null,
    registration: false,
    source_image_url: event.image_url,
    category: event.category,
    club: event.host,
    club_id: null,
    verified: false,
    cancelled: false,
    added_at: event.added_at,
    // A department's calendar never says when it listed an event, so none is new.
    announced_at: null,
    is_directory_event: false,
    featured: false,
    title_svg: null,
  };
}
