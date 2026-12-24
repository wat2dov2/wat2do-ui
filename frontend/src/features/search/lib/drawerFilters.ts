import type { TFunction } from "i18next";
import type { useSearch } from "@/features/search/hooks/useSearch";
import { DEFAULT_HOST_SCOPE, getEventQuickFilters, START_FROM_NOW } from "@/shared/constants/eventFilters";
import { newlyAddedSince } from "@/shared/utils/date";
import { priceRangeLabel } from "@/shared/utils/filter";

type SearchFilters = ReturnType<typeof useSearch>;

/** One on/off chip of the drawer's "Show only" group. */
export interface DrawerFilter {
  key: string;
  label: string;
  on: boolean;
  toggle: () => void;
}

/** A filter of the drawer that is on: it also shows in the row, where a tap turns it off. */
export interface DrawerFilterOn {
  key: string;
  label: string;
  turnOff: () => void;
}

interface ShowOnlyOptions {
  profileCompleted: boolean;
  /** Turns Going on, or asks a signed-out reader to sign up first. */
  requestGoing: (turnOn: () => void) => void;
  t: TFunction;
}

/** The quick filters the short row leaves to the drawer, in the row's own order. */
export function showOnlyFilters(filters: SearchFilters, { profileCompleted, requestGoing, t }: ShowOnlyOptions): DrawerFilter[] {
  return getEventQuickFilters({
    // One left on can always be found and turned off.
    profileCompleted: profileCompleted || filters.goingFilter,
    sportsGameAvailable: filters.sportsGameAvailable,
  }).flatMap((config): DrawerFilter[] => {
    switch (config.id) {
      // Left out: those in the row, those in a drawer group of their own, and exam de-stress, one of the campus seasons.
      case "emailed":
      case "date":
      case "location":
      case "freeFoodOnCampus":
      case "moreFilters":
      case "hostScope":
      case "minGoing":
      case "price":
      case "hasFood":
      case "examDestress":
        return [];
      case "campusSeasons":
        return filters.campusSeasonOptions.map((season) => ({
          key: `season-${season.id}`,
          label: season.label,
          on: filters.campusSeasonIds.includes(season.id),
          toggle: () => filters.toggleCampusSeason(season.id),
        }));
      case "new":
        return [{
          key: config.id,
          label: t(config.labelKey),
          on: Boolean(filters.addedSince),
          toggle: () => filters.setAddedSince(filters.addedSince ? "" : newlyAddedSince()),
        }];
      default: {
        const on = filters[config.value];
        const toggle = () => filters[config.action](!on);
        return [{
          key: config.id,
          label: t(config.labelKey),
          on,
          // Turning it off never needs an account.
          toggle: config.id === "going" && !on ? () => requestGoing(toggle) : toggle,
        }];
      }
    }
  });
}

/** The picked start as the reader typed it: a school's local date and time, never shifted by the browser's zone. */
function startFromLabel(startFrom: string, language: string): string {
  return new Intl.DateTimeFormat(language, { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", timeZone: "UTC" })
    .format(new Date(`${startFrom}Z`));
}

/** Every filter of the drawer that is on, in the drawer's order: the short row shows them, and More counts them. */
export function drawerFiltersOn(
  filters: SearchFilters,
  showOnly: readonly DrawerFilter[],
  { t, language }: { t: TFunction; language: string },
): DrawerFilterOn[] {
  const on: DrawerFilterOn[] = showOnly
    .filter((filter) => filter.on)
    .map(({ key, label, toggle }) => ({ key, label, turnOff: toggle }));

  for (const category of filters.categoryOptions) {
    if (filters.selectedCategories.includes(category.id)) {
      on.push({ key: `category-${category.id}`, label: category.label, turnOff: () => filters.toggleCategory(category.id) });
    }
  }
  if (filters.hasFoodFilter) {
    on.push({ key: "hasFood", label: t("filters.hasFood"), turnOff: () => filters.setHasFoodFilter(false) });
  }
  for (const food of filters.selectedFoods) {
    on.push({
      key: `food-${food}`,
      label: `${t("filters.food")}: ${food}`,
      turnOff: () => filters.setSelectedFoods(filters.selectedFoods.filter((item) => item !== food)),
    });
  }
  const price = priceRangeLabel(filters.minPrice, filters.maxPrice, t("common.free"));
  if (price !== null) {
    on.push({
      key: "price",
      label: price,
      turnOff: () => {
        filters.setMinPrice("");
        filters.setMaxPrice("");
      },
    });
  }
  for (const day of filters.dayOptions) {
    if (filters.selectedDays.includes(day.id)) {
      on.push({ key: `day-${day.id}`, label: day.label, turnOff: () => filters.toggleDay(day.id) });
    }
  }
  if (filters.startFrom !== START_FROM_NOW) {
    on.push({
      key: "startFrom",
      label: filters.startFrom
        ? `${t("filters.startsFrom")}: ${startFromLabel(filters.startFrom, language)}`
        : t("events.seePastEvents"),
      turnOff: () => filters.setStartFrom(START_FROM_NOW),
    });
  }
  if (filters.minGoing > 0) {
    on.push({ key: "minGoing", label: `>${t("events.goingCount", { count: filters.minGoing })}`, turnOff: () => filters.setMinGoing(0) });
  }
  if (filters.nonClubs !== null && filters.hostScope !== DEFAULT_HOST_SCOPE) {
    on.push({ key: "hostScope", label: t(`filters.hostScope.${filters.hostScope}`), turnOff: () => filters.setHostScope(DEFAULT_HOST_SCOPE) });
  }
  for (const club of filters.selectedClubs) {
    on.push({
      key: `club-${club}`,
      label: `${t("filters.club")}: ${club}`,
      turnOff: () => filters.setSelectedClubs(filters.selectedClubs.filter((item) => item !== club)),
    });
  }
  if (filters.registration) {
    on.push({ key: "registration", label: t("filters.registration"), turnOff: () => filters.setRegistration(false) });
  }
  return on;
}
