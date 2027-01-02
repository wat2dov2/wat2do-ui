import type { PlaceCount } from "@/features/events/lib/campusPicture";
import type { Position } from "@/shared/types";
import type { Occurrence } from "@/shared/utils/date";
import type { TileImage } from "@/shared/utils/media";

/** What the About page's cards show of an event. */
export interface EventPreview {
  id: number;
  title: string;
  location: string;
  /** Its next date alone. */
  occurrences: Occurrence[];
  image: TileImage | null;
}

/** A month of the calendar: the categories of each day's events, by the day's number. */
export interface MonthPreview {
  year: number;
  /** From 0, as `Date` counts them. */
  month: number;
  days: Record<number, string[]>;
}

export type PositionPreview = Pick<Position, "id" | "title" | "club_name" | "club_logo_url" | "is_active" | "source_gone" | "deadline_at" | "deadline_date" | "added_at">;

/** What the About page's cards show of one school. A feed that cannot be read leaves its part null, never zero. */
export interface FeaturePreviews {
  /** Soonest first. */
  events: EventPreview[];
  month: MonthPreview;
  /** The campus buildings with events, and how many each has. */
  places: PlaceCount[];
  positions: PositionPreview[] | null;
  clubs: { count: number; logos: string[] } | null;
  /** The event whose poster is read. */
  poster: EventPreview | null;
  /** The event the reminder is for. */
  reminder: EventPreview | null;
}

/** How many of each the cards have room for. */
export const PREVIEW_COUNTS = { events: 4, positions: 3, logos: 10 } as const;
