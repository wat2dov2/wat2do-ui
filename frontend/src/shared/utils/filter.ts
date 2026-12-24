import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import type { EventDateFilter } from "@/shared/types/filter.types";

/** Count narrowing filters, excluding the separate search field and sort order. */
export function getFilterCounts(filters: {
  selectedCategories: string[];
  selectedLocations: string[];
  selectedFoods: string[];
  selectedDays: string[];
  minPrice: string;
  maxPrice: string;
  minGoing: number;
  registration: boolean;
  selectedClubs: string[];
  hasFoodFilter: boolean;
  employersOnCampus: boolean;
  freeFoodOnCampus: boolean;
  competitions: boolean;
  featured: boolean;
  sportsGame: boolean;
  recurring: boolean;
  campusSeasonIds: string[];
  goingFilter: boolean;
  addedSince?: string;
  emailedEventIds: number[];
  dateFilter?: EventDateFilter;
  startFrom: string;
}): number {
  return (
    filters.selectedCategories.length +
    // The places are one choice, however many are picked (unpicking one from All picks the rest).
    Number(filters.selectedLocations.length > 0) +
    filters.selectedFoods.length +
    filters.selectedDays.length +
    (filters.minPrice ? 1 : 0) +
    (filters.maxPrice ? 1 : 0) +
    (filters.minGoing > 0 ? 1 : 0) +
    (filters.registration ? 1 : 0) +
    filters.selectedClubs.length +
    (filters.hasFoodFilter ? 1 : 0) +
    (filters.employersOnCampus ? 1 : 0) +
    (filters.freeFoodOnCampus ? 1 : 0) +
    (filters.competitions ? 1 : 0) +
    (filters.featured ? 1 : 0) +
    (filters.sportsGame ? 1 : 0) +
    (filters.recurring ? 1 : 0) +
    filters.campusSeasonIds.length +
    (filters.goingFilter ? 1 : 0) +
    (filters.addedSince ? 1 : 0) +
    (filters.emailedEventIds.length > 0 ? 1 : 0) +
    (filters.dateFilter && filters.dateFilter !== "any" ? 1 : 0) +
    // The start counts once the reader moves it off the clock; by default it is silent.
    (filters.startFrom !== START_FROM_NOW ? 1 : 0)
  );
}

/** How a price range reads on its chip: "Free", "≥ $5", "≤ $20" or "$5 - $20"; null for any price. */
export function priceRangeLabel(minPrice: string, maxPrice: string, free: string): string | null {
  if (minPrice === "" && maxPrice === "0") return free;
  if (minPrice !== "" && maxPrice !== "") return `$${Number(minPrice)} - $${Number(maxPrice)}`;
  if (minPrice !== "") return `≥ $${Number(minPrice)}`;
  return maxPrice !== "" ? `≤ $${Number(maxPrice)}` : null;
}
