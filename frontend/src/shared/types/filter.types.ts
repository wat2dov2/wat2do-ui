export type EventDateFilter =
  | "any"
  | "today"
  | "tomorrow"
  | "thisWeek"
  | "thisWeekend"
  | "nextWeek"
  | "custom";

/** How the events page shows its events: cards, a map of the campus, or a calendar. */
export type EventBrowseView = "grid" | "map" | "calendar";

/**
 * Whose events the page lists: student clubs' alone, everyone's, or only the
 * institution's (the campus's own and the student union's,
 * `clubs.organizer_kind`).
 */
export type EventHostScope = "clubs" | "all" | "institutional";

export interface FilterState {
  searchQuery: string;
  categories: string[];
  locations: string[];
  foods: string[];
  days: string[];
  minPrice: string;
  maxPrice: string;
  minGoing: number;
  registration: boolean;
  clubs: string[];
  hasFood: boolean;
  employersOnCampus: boolean;
  freeFoodOnCampus: boolean;
  competitions: boolean;
  featured: boolean;
  sportsGame: boolean;
  recurring: boolean;
  /**
   * Clubs only until the reader picks another (Tony, 2026-12-23). Only readers
   * trying campus events out can pick; anyone else gets every event.
   */
  hostScope: EventHostScope;
  campusSeasonIds: string[];
  going: boolean;
  sortBy: string;
  sortOrder: "asc" | "desc";
  /** The New filter: only what clubs announced since then (`announced_at`), or `""`. */
  addedSince: string;
  /** The events an email named, while its link lists them alone; else empty. */
  emailedEventIds: number[];
  dateFilter: EventDateFilter;
  /** The first and last day of a `custom` date filter, both listed: the same day twice is that day alone. */
  customDate: string;
  customDateEnd: string;
  /**
   * The start date and time the list begins at: events still on at that moment
   * or later. `"now"` (the default) follows the clock, which is what keeps
   * ended events out; `""` sets no start, so past events are listed too; any
   * other value is a school-local `yyyy-MM-ddTHH:mm` the reader picked.
   */
  startFrom: string;
}
