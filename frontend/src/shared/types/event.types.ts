/**
 * Event-related types
 *
 * `Event` is the generated backend event shape intersected with a handful of
 * optional view-only fields populated on the frontend (isLive, addedDate). The
 * public list returns `ApiEventSummaryResponse`; detail/edit flows return
 * `ApiEventPublicResponse`/`ApiEventResponse`. Do NOT hand-write new API fields
 * here - add them to the backend Pydantic model and regenerate via
 * `npm run generate-types`.
 */

import type {
  ApiEventPublicResponse,
  ApiEventResponse,
  ApiEventSummaryResponse,
} from "@/shared/generated";

type EventApiShape = ApiEventResponse | ApiEventPublicResponse | ApiEventSummaryResponse;

/** View-only fields computed from the API payload on the frontend. */
interface EventViewOnlyFields {
  /** Date object parsed from added_at. */
  addedDate?: Date;
  /** Live/upcoming/past flag derived elsewhere. */
  isLive?: boolean;
  /** Full-detail/admin-only fields are absent from list summaries. */
  description?: ApiEventResponse["description"];
  source_url?: ApiEventResponse["source_url"];
  club_logo_url?: ApiEventResponse["club_logo_url"];
  ig_handle?: ApiEventResponse["ig_handle"];
  created_by?: ApiEventResponse["created_by"];
  /** Org link/social fields are embedded only on the list summary shape. */
  club_page?: ApiEventSummaryResponse["club_page"];
  club_ig?: ApiEventSummaryResponse["club_ig"];
  club_discord?: ApiEventSummaryResponse["club_discord"];
  /** The companies its post or poster names, which the search reads and no page shows. */
  companies?: ApiEventSummaryResponse["companies"];
  /**
   * A campus event not open to everyone yet (`GET /events/campus`), which only the accounts trying campus
   * events out can read: it has no page to link, share or load, and no reminder can be kept for it.
   */
  preview?: true;
}

export type Event = EventApiShape & EventViewOnlyFields;

export interface EventFormOccurrence {
  id?: string;
  original?: { dtstart_utc: string; dtend_utc?: string | null };
  dtstart_local: string;
  dtend_local: string;
  /** This date has tickets, while the event's tickets are on. */
  tickets: boolean;
}

/**
 * One release of an event's tickets as its club sets it: it goes on sale at
 * its time and stays on sale until it sells out or the date is over.
 */
export interface EventFormTicketRelease {
  /** A saved release's id; absent while it is new. */
  id?: string;
  /** When it goes on sale, as typed in the form's time zone ("yyyy-MM-ddTHH:mm"). */
  on_sale_local: string;
  /** Tickets for each date with tickets, as typed; empty is no limit. */
  quantity: string;
  /** The price as typed; empty is free. */
  price: string;
}

/** An event's tickets as its club sets them in the event's form. */
export interface EventFormTickets {
  enabled: boolean;
  /** In the order they go on sale. */
  releases: EventFormTicketRelease[];
}

// Event creation/edit form data (matches EventFormData from SubmitEventModal).
// The owning club (club_id) is the single source of truth for the event's
// club/school - those are derived server-side, never entered.
export interface EventFormData {
  /** School clock used to interpret the form's wall-clock inputs. */
  timeZone: string;
  club_id: number | null;
  title: string;
  description: string;
  occurrences: EventFormOccurrence[];
  location: string;
  /**
   * Where the map places the event, never typed: it follows `location`, and
   * is empty for an online event or a venue still to be announced.
   */
  map_location: string;
  category: string;
  price: number;
  food: string[];
  registration: boolean;
  /** Optional link to where the event was announced. */
  source_url?: string | null;
  source_image_url?: string | null;
  /** Only the club's own team sets these; the form saves them after the event. */
  tickets: EventFormTickets;
}

// Form validation errors
export interface ValidationErrors {
  title?: string;
  club_id?: string;
  occurrences?: string;
  location?: string;
}
