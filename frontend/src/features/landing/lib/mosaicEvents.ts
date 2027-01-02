import type { Event } from "@/shared/types";

/** The parts of an event `npm run build-event-mosaic` writes for its card; what the event does not have is left out. */
type MosaicEventDetails = Pick<Event, "id" | "title">
  & Partial<Pick<Event, "location" | "price" | "food" | "registration" | "source_image_url" | "club_id" | "club" | "club_logo_url" | "cohosts" | "verified">>
  & { occurrences: { dtstart_utc: string; dtend_utc?: string }[] };

/** The file with each poster's event, in atlas order; a position's poster has none. */
export interface MosaicEventsFile {
  school: string;
  events: (MosaicEventDetails | null)[];
}

/**
 * The event each poster of the atlas is from, in its order, as an event card
 * takes it; null for a position's poster, which has no event card.
 *
 * Only a hovered mosaic loads the file, about 100 KB on the wire. One file for
 * every event means the next square's card shows at once, and moving across the
 * squares asks the API for nothing.
 */
export function mosaicEvents({ school, events }: MosaicEventsFile): (Event | null)[] {
  return events.map((event) => event && {
    registration: false,
    verified: false,
    cancelled: false,
    featured: false,
    is_directory_event: false,
    source_gone: false,
    title_svg: null,
    added_at: "",
    school,
    ...event,
    occurrences: event.occurrences.map((occurrence) => ({ id: occurrence.dtstart_utc, ...occurrence })),
  });
}
