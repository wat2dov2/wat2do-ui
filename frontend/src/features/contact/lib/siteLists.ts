import type { TFunction } from "i18next";

import { useClubFiltersStore } from "@/features/clubs/store/clubFilters.store";
import { searchedDays } from "@/features/contact/lib/steps";
import type { SiteMessageList } from "@/features/contact/lib/siteMessage";
import { NO_POSITION_FILTERS, usePositionFiltersStore } from "@/features/positions/store/positionFilters.store";
import { clearNarrowingFilterState, storeStatesToFilterState } from "@/features/search/api/filterService";
import { useSearchStore } from "@/features/search/store/search.store";
import { EVENTS_RESULTS_PATH, ROUTES } from "@/shared/constants/routes";
import type { EventBrowseView, FilterState } from "@/shared/types/filter.types";
import { addCalendarDays } from "@/shared/utils/date";

/** The day after `day` ("2027-01-08"). */
function dayAfter(day: string): string {
  return addCalendarDays(new Date(`${day}T00:00:00Z`), 1).toISOString().slice(0, 10);
}

/** The days a list asks for as the events page's own filter; a day that is over counts from `today`. */
function dateFilters({ from, to }: SiteMessageList, today: string): Partial<FilterState> {
  const first = from > today ? from : today;
  if (!to) return first > today ? { startFrom: `${first}T00:00` } : {};
  if (to === first && first === today) return { dateFilter: "today" };
  if (to === first && first === dayAfter(today)) return { dateFilter: "tomorrow" };
  return { dateFilter: "custom", customDate: first, customDateEnd: to };
}

/** An events list as the events page's own filters, over `current`'s standing choices. */
export function eventListFilters(list: SiteMessageList, today: string, current: FilterState): FilterState {
  return {
    ...clearNarrowingFilterState(current),
    searchQuery: list.words,
    freeFoodOnCampus: list.free_food,
    maxPrice: list.free_only ? "0" : "",
    competitions: list.kind === "competition",
    employersOnCampus: list.kind === "career",
    sportsGame: list.kind === "sports",
    ...dateFilters(list, today),
  };
}

/** A roles list as the positions page's own filters. */
export function roleListFilters(list: SiteMessageList) {
  return { ...NO_POSITION_FILTERS, positionType: list.role_type === "any" ? "all" as const : list.role_type, past: list.past };
}

/**
 * Sets the events page up in `view`, with `list`'s filters or none. What the
 * reader kept there comes back first: on the page it would undo the view.
 */
export function prepareEventsPage(school: string, view: EventBrowseView, today: string, list?: SiteMessageList) {
  const store = useSearchStore.getState();
  store.keepFor(school);
  const current = storeStatesToFilterState(useSearchStore.getState());
  store.setFilterState(list ? eventListFilters(list, today, current) : clearNarrowingFilterState(current));
  store.setView(view);
}

/** The page of `list`, and what sets it up as the link to it is followed. */
export function listLink(list: SiteMessageList, school: string, today: string): { href: string; prepare: () => void } {
  switch (list.in) {
    case "events":
      return { href: EVENTS_RESULTS_PATH, prepare: () => prepareEventsPage(school, "grid", today, list) };
    case "clubs":
      return {
        href: ROUTES.CLUBS,
        prepare: () => {
          const { defaultFilters, searchFor } = useClubFiltersStore.getState();
          searchFor(list.words, defaultFilters);
        },
      };
    case "roles":
      return { href: ROUTES.POSITIONS, prepare: () => usePositionFiltersStore.getState().searchFor(list.words, roleListFilters(list)) };
  }
}

const LISTING_KEYS = { events: "navigation.events", clubs: "navigation.clubs", roles: "navigation.positions" } as const;

function describeDays(list: SiteMessageList, today: string, t: TFunction, language: string): string | null {
  const { dateFilter, customDate = "", customDateEnd = "", startFrom } = dateFilters(list, today);
  if (dateFilter === "today") return t("events.dateFilter.today");
  if (dateFilter === "tomorrow") return t("events.dateFilter.tomorrow");
  if (startFrom) return `${t("filters.startsFrom")} ${searchedDays(list.from, list.from, language)}`;
  return searchedDays(customDate, customDateEnd, language);
}

/** What `list` is of and what narrows it, as the pages' own filters say it: "Events", "Free food", "Today". */
export function describeList(list: SiteMessageList, today: string, t: TFunction, language: string): string[] {
  return [
    t(LISTING_KEYS[list.in]),
    list.words && `\u2068“${list.words}”\u2069`,
    ...(list.in === "events" ? [
      list.free_food && t("filters.freeFoodOnCampus"),
      list.free_only && t("common.free"),
      list.kind === "competition" && t("filters.competitions"),
      list.kind === "career" && t("filters.employersOnCampus"),
      list.kind === "sports" && t("filters.sportsGame"),
      describeDays(list, today, t, language),
    ] : []),
    ...(list.in === "roles" ? [
      list.role_type !== "any" && t(`positions.types.${list.role_type}`),
      list.past && t("positions.pastPositions"),
    ] : []),
  ].filter((part): part is string => Boolean(part));
}
