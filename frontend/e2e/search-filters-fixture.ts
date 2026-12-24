import type { useSearch } from "../src/features/search/hooks/useSearch";
import { START_FROM_NOW } from "../src/shared/constants/eventFilters";

export type SearchFilters = ReturnType<typeof useSearch>;

/** Filters as `useSearch` gives them, all off but `overrides`; every setter and toggle records its call. */
export function filtersWith(overrides: Partial<SearchFilters> = {}) {
  const calls: [string, ...unknown[]][] = [];
  const values = {
    goingFilter: false, freeFood: false, competitions: false, featured: false, employersOnCampus: false, recurring: false,
    sportsGame: false, sportsGameAvailable: true, addedSince: "", campusSeasonIds: [],
    campusSeasonOptions: [{ id: "finals", label: "Finals" }, { id: "destress", label: "Exam de-stress" }],
    categoryOptions: [{ id: "Sports", label: "Sports" }, { id: "Music", label: "Music" }], selectedCategories: [],
    hasFoodFilter: false, selectedFoods: [], minPrice: "", maxPrice: "", minGoing: 0,
    dayOptions: [{ id: "Monday", label: "Mon" }, { id: "Friday", label: "Fri" }], selectedDays: [],
    locationOptions: [], selectedLocations: [], dateFilter: "any", customDate: "",
    startFrom: START_FROM_NOW, startNowMs: null, nonClubs: null, hostScope: "clubs", selectedClubs: [], registration: false,
    emailedEventIds: [], canReset: false, ...overrides,
  };
  const filters = new Proxy(values, {
    get: (target, key: string) => key in target
      ? target[key as keyof typeof target]
      : (...args: unknown[]) => { calls.push([key, ...args]); },
  }) as unknown as SearchFilters;
  return { filters, calls };
}
