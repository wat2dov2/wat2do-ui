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
   * Leave out the events the campus runs (`clubs.organizer_kind` campus).
   * Only readers trying campus events out see the chip; for anyone else it
   * keeps nothing out.
   */
  clubsOnly: boolean;
  campusSeasonIds: string[];
  going: boolean;
  sortBy: string;
  sortOrder: "asc" | "desc";
  addedSince: string;
  dateFilter: EventDateFilter;
  customDate: string;
  /**
   * The start date and time the list begins at: events still on at that moment
   * or later. `"now"` (the default) follows the clock, which is what keeps
   * ended events out; `""` sets no start, so past events are listed too; any
   * other value is a school-local `yyyy-MM-ddTHH:mm` the reader picked.
   */
  startFrom: string;
}
