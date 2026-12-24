import details from "@/assets/event-mosaic-uwaterloo-events.json";
import type { Event } from "@/shared/types";

/** The parts of an event `npm run build-event-mosaic` writes for its card; what the event does not have is left out. */
type MosaicEventDetails = Pick<Event, "id" | "title">
  & Partial<Pick<Event, "location" | "price" | "food" | "registration" | "source_image_url" | "club_id" | "club" | "club_logo_url" | "cohosts" | "verified">>
  & { occurrences: { dtstart_utc: string; dtend_utc?: string }[] };

const events: readonly MosaicEventDetails[] = details.events;

/**
 * The event whose poster is number `poster` in the atlas, as its card takes it.
 *
 * Only a hovered mosaic loads this module, about 100 KB on the wire. One file
 * for every event means the next square's card shows at once, and moving across
 * the squares asks the API for nothing.
 */
export function mosaicEvent(poster: number): Event {
  const event = events[poster];
  return {
    registration: false,
    verified: false,
    cancelled: false,
    featured: false,
    is_directory_event: false,
    title_svg: null,
    added_at: "",
    school: details.school,
    ...event,
    occurrences: event.occurrences.map((occurrence) => ({ id: occurrence.dtstart_utc, ...occurrence })),
  };
}
