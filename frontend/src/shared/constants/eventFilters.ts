import type { EventBrowseView, EventHostScope } from "@/shared/types/filter.types";

export const availableDays = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];

/** Event metadata may retain categories that are no longer offered as filters. */
export function getEventFilterCategories(categories: readonly string[]): string[] {
  return categories.filter(category => category !== "Media & Web");
}

/** The default start filter: the clock, so the list begins with what is still on. */
export const START_FROM_NOW = "now";

/**
 * The view the events page opens on: the grid (Tony, 2026-12-12: "i want grid
 * to be default view"), until the reader picks another, which is kept for that
 * school (keptFilters).
 */
export const DEFAULT_EVENT_VIEW: EventBrowseView = "grid";

const EVENT_BROWSE_VIEWS: readonly unknown[] = ["grid", "map", "calendar"] satisfies EventBrowseView[];

export function isEventBrowseView(value: unknown): value is EventBrowseView {
  return EVENT_BROWSE_VIEWS.includes(value);
}

/** In the order the host choice lists them (Tony, 2026-12-23). */
export const EVENT_HOST_SCOPES: readonly EventHostScope[] = ["clubs", "all", "institutional"];

export const DEFAULT_HOST_SCOPE: EventHostScope = "clubs";

/** Shared by the live filter controls and their initial loading shell, in the order the row shows them. */
const eventQuickFilters = [
  // Only while a morning email's link lists the events it named; pressing it lists every event again.
  { id: "emailed", labelKey: "settings.notifications.morningEmail" },
  // Tony's order (12-08): right after the view come the day and the places, then the chips; More filters
  // sits at the far right end of the row, after the category chips (the header renders it last).
  { id: "date", labelKey: "events.dateFilter.any" },
  { id: "location", labelKey: "filters.allLocations" },
  // Only for readers trying campus events out (Tony, 2026-12-12: right after the places).
  { id: "hostScope", labelKey: "filters.hostScope.clubs" },
  { id: "going", labelKey: "filters.going", value: "goingFilter", action: "setGoingFilter", requiresProfile: true },
  // Tony's order (11-28): Free food, Competitions, Featured, New and Networking events come first among the
  // chips; they share their labels and fields with the events page's rows.
  { id: "freeFoodOnCampus", labelKey: "filters.freeFoodOnCampus", value: "freeFood", action: "setFreeFood" },
  { id: "competitions", labelKey: "filters.competitions", value: "competitions", action: "setCompetitions" },
  { id: "featured", labelKey: "filters.featured", value: "featured", action: "setFeatured" },
  { id: "new", labelKey: "common.newlyAddedFilter.last24Hours" },
  { id: "employersOnCampus", labelKey: "filters.employersOnCampus", value: "employersOnCampus", action: "setEmployersOnCampus" },
  // Tony, 2026-12-29: right after Networking events (until then a switch under More filters).
  { id: "registration", labelKey: "common.registrationRequired", value: "registration", action: "setRegistration" },
  { id: "campusSeasons" },
  { id: "recurring", labelKey: "filters.recurring", value: "recurring", action: "setRecurring" },
  { id: "sportsGame", labelKey: "filters.sportsGame", value: "sportsGame", action: "setSportsGame" },
  { id: "examDestress" },
  { id: "minGoing", labelKey: "events.goingCount" },
  { id: "price", labelKey: "filters.anyPrice" },
  { id: "hasFood", labelKey: "filters.food", value: "hasFoodFilter", action: "setHasFoodFilter" },
  { id: "moreFilters" },
] as const;

/** Loading shells only show controls whose availability is already established. */
export function getEventQuickFilters({
  profileCompleted = false,
  sportsGameAvailable = false,
  hostScopeAvailable = false,
  emailedEventsListed = false,
}: { profileCompleted?: boolean; sportsGameAvailable?: boolean; hostScopeAvailable?: boolean; emailedEventsListed?: boolean } = {}) {
  return eventQuickFilters.filter(config =>
    (!("requiresProfile" in config) || profileCompleted) &&
    (config.id !== "sportsGame" || sportsGameAvailable) &&
    (config.id !== "hostScope" || hostScopeAvailable) &&
    (config.id !== "emailed" || emailedEventsListed),
  );
}
