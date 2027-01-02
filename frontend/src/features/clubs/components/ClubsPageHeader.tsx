import { lazy } from "react";
import { useTranslation } from "react-i18next";
import { useRequestSchool } from "@/app/client-providers";
import type { ClubSuggestionsProps } from "@/features/clubs/components/ClubSuggestions";
import type { useClubsPage } from "@/features/clubs/hooks/useClubsPage";
import { useSchoolListIntro } from "@/shared/hooks/useSchoolListIntro";
import { PageHeader } from "@/shared/layout";
import { FilterBar } from "@/shared/layout/filter-bar";
import { Button } from "@/shared/ui/button";
import { ChoiceFilter } from "@/shared/ui/choice-filter";
import { HostScopeSelect } from "@/shared/ui/host-scope-select";
import { IntegerFilter } from "@/shared/ui/integer-filter";
import { NewlyAddedFilterButton } from "@/shared/ui/newly-added-filter-button";
import { PageCountHeading, PLACEHOLDER_COUNT } from "@/shared/ui/page-count-heading";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/shared/ui/select";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";
import { translateCategory } from "@/shared/utils/event";
import { POSITION_MINIMUMS, type ClubScope, type PositionMinimum } from "@/features/clubs/store/clubFilters.store";

const ClubSuggestions = lazy(() =>
  import("@/features/clubs/components/ClubSuggestions").then((module) => ({ default: module.ClubSuggestions })),
);

/** The directory controls the header shows; the route's loading state passes their kept values. */
export type ClubsHeaderState = Pick<
  ReturnType<typeof useClubsPage>,
  | "appliedQueryKey" | "addedSince" | "setAddedSince" | "clearNew"
  | "searchQuery" | "setSearchQuery" | "submitSearch" | "clearSearch"
  | "minEvents" | "setMinEvents" | "minPositions" | "setMinPositions" | "selectedCategories" | "toggleCategory"
  | "allCategories" | "activeTab" | "setActiveTab" | "hostScope" | "setHostScope" | "canReset" | "resetFilters"
>;

interface ClubsPageHeaderProps {
  state: ClubsHeaderState;
  /** Null while the directory loads. */
  count: number | null;
  /** When the school's directory was read; null in the route's loading state. */
  updatedAtMs: number | null;
  /** The route's loading state draws this header in the page's place. */
  placeholder?: boolean;
  disabled: boolean;
  /** What the search box suggests; absent in the route's loading state, which suggests nothing. */
  suggestions?: ClubSuggestionsProps;
}

/** What the count counts, as the host choice has it: clubs, institutions or both. */
function countLabelKey(count: number | null, hostScope: ClubsHeaderState["hostScope"]) {
  if (hostScope === "institutional") return count === 1 ? "clubs.institutionLabel" : "clubs.institutionsLabel";
  if (hostScope === "all") return "clubs.clubsAndInstitutionsLabel";
  return "clubs.clubLabel";
}

/**
 * The clubs page's heading, search and filter row. The route's loading state
 * renders this same header, so nothing above the directory moves when it arrives.
 */
export function ClubsPageHeader({ state, count, updatedAtMs, placeholder, disabled, suggestions }: ClubsPageHeaderProps) {
  const { t } = useTranslation();
  const intro = useSchoolListIntro("clubs", useRequestSchool(), updatedAtMs);
  const tabOptions = [
    { value: "all" as const, label: t("clubs.allClubs") },
    { value: "followed" as const, label: t("clubs.followedClubs") },
    { value: "claimed" as const, label: t("clubs.claimedClubs") },
  ] satisfies Array<{ value: ClubScope; label: string }>;
  const activeTabOption =
    tabOptions.find((option) => option.value === state.activeTab) ?? tabOptions[0]!;
  const positionsLabel = (minimum: PositionMinimum) =>
    minimum === 1 ? t("clubs.positionFilter.any") : t("clubs.positionFilter.atLeast", { count: minimum });

  return (
    <PageHeader variant="listing" placeholder={placeholder} {...intro}>
      <PageCountHeading
        count={count}
        label={t(countLabelKey(count, state.hostScope), { count: count ?? PLACEHOLDER_COUNT })}
      />

      <SubmittedSearchInput
        size="lg"
        value={state.searchQuery}
        onChange={state.setSearchQuery}
        onSubmit={state.submitSearch}
        onClear={state.clearSearch}
        placeholder={t("clubs.searchPlaceholder")}
        submitLabel={t("common.search")}
        clearLabel={t("clubs.clearSearch")}
        suggestions={suggestions ? <ClubSuggestions {...suggestions} /> : undefined}
      />

      <FilterBar appliedQueryKey={state.appliedQueryKey} disabled={disabled} refreshKey={state.allCategories.length} data-testid="club-category-filter-scroll" onReset={state.canReset ? state.resetFilters : undefined}
        more={{ count: state.selectedCategories.length + Number(state.minEvents > 0) + Number(state.minPositions !== null) + Number(Boolean(state.addedSince)) + Number(state.activeTab !== "all") }}
      >
        {/* First in the row, so it scrolls with the filters instead of staying pinned. */}
        <Select
          value={state.activeTab}
          onValueChange={(value) => state.setActiveTab(value as ClubScope)}
        >
          <SelectTrigger size="sm" aria-label={activeTabOption.label}>
            {/* The label renders with the page; an empty value would fill in only after hydration. */}
            <SelectValue>{activeTabOption.label}</SelectValue>
          </SelectTrigger>
          <SelectContent align="start">
            {tabOptions.map((option) => (
              <SelectItem key={option.value} value={option.value}>
                {option.label}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {state.hostScope ? <HostScopeSelect value={state.hostScope} onChange={state.setHostScope} /> : null}
        <ChoiceFilter
          label={state.minPositions === null ? t("navigation.positions") : positionsLabel(state.minPositions)}
          listLabel={t("navigation.positions")}
          options={POSITION_MINIMUMS.map((minimum) => ({ value: minimum, label: positionsLabel(minimum) }))}
          value={state.minPositions}
          active={state.minPositions !== null}
          onChange={state.setMinPositions}
          clear={{ label: t("clubs.positionFilter.clear"), onClear: () => state.setMinPositions(null) }}
        />
        <NewlyAddedFilterButton
          value={state.addedSince}
          onValueChange={state.setAddedSince}
          onClear={state.clearNew}
        />
        <IntegerFilter
          value={state.minEvents}
          active={state.minEvents > 0}
          onChange={(value) => state.setMinEvents(Number(value))}
          label={t("clubs.eventCount", { count: state.minEvents })}
          inputLabel={t("clubs.minimumEvents")}
        />
        {state.allCategories.map((category) => (
          <Button
            activation="click"
            key={category}
            variant={state.selectedCategories.includes(category) ? "primary" : "outline"}
            size="sm"
            onClick={() => state.toggleCategory(category)}
            aria-pressed={state.selectedCategories.includes(category)}
          >
            {translateCategory(category, t)}
          </Button>
        ))}
      </FilterBar>
    </PageHeader>
  );
}
