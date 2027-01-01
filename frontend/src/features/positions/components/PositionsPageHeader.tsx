import { lazy, useId } from "react";
import { useTranslation } from "react-i18next";
import { useRequestSchool } from "@/app/client-providers";
import { POSITION_TYPES } from "@/features/positions/api/positions.api";
import type { PositionSuggestionsProps } from "@/features/positions/components/PositionSuggestions";
import type { usePositionsPage } from "@/features/positions/hooks/usePositionsPage";
import { useSchoolListIntro } from "@/shared/hooks/useSchoolListIntro";
import { PageHeader } from "@/shared/layout";
import { FilterBar } from "@/shared/layout/filter-bar";
import { Button } from "@/shared/ui/button";
import { NewlyAddedFilterButton } from "@/shared/ui/newly-added-filter-button";
import { PageCountHeading, PLACEHOLDER_COUNT, type PageCountHeadingProps } from "@/shared/ui/page-count-heading";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";
import { SwitchField } from "@/shared/ui/switch-field";

const PositionSuggestions = lazy(() =>
  import("@/features/positions/components/PositionSuggestions").then((module) => ({ default: module.PositionSuggestions })),
);

/** The directory controls the header shows; the route's loading state passes their kept values. */
export type PositionsHeaderState = Pick<
  ReturnType<typeof usePositionsPage>,
  | "appliedQueryKey" | "searchQuery" | "setSearchQuery" | "submitSearch" | "clearSearch"
  | "positionType" | "setPositionType" | "addedSince" | "setAddedSince" | "clearNew" | "past" | "setPast" | "canReset" | "resetFilters"
>;

interface PositionsPageHeaderProps {
  state: PositionsHeaderState;
  /** Null while the directory loads. */
  count: number | null;
  /** When the school's directory was read; null in the route's loading state. */
  updatedAtMs: number | null;
  /** The route's loading state draws this header in the page's place. */
  placeholder?: boolean;
  latest: PageCountHeadingProps["latest"];
  disabled: boolean;
  /** What the search box suggests; absent in the route's loading state, which suggests nothing. */
  suggestions?: PositionSuggestionsProps;
}

/**
 * The positions page's heading, search and filter row. The route's loading
 * state renders this same header, so nothing above the list moves when it arrives.
 */
export function PositionsPageHeader({ state, count, updatedAtMs, placeholder, latest, disabled, suggestions }: PositionsPageHeaderProps) {
  const { t } = useTranslation();
  const intro = useSchoolListIntro("positions", useRequestSchool(), updatedAtMs);
  const pastId = useId();
  return (
    <PageHeader variant="listing" placeholder={placeholder} {...intro}>
      <PageCountHeading
        count={count}
        label={t(state.past ? "positions.pastPosition" : "positions.position", { count: count ?? PLACEHOLDER_COUNT })}
        latest={latest}
      />
      <SubmittedSearchInput
        size="lg"
        value={state.searchQuery}
        onChange={state.setSearchQuery}
        onSubmit={state.submitSearch}
        onClear={state.clearSearch}
        placeholder={t("positions.searchPlaceholder")}
        submitLabel={t("common.search")}
        clearLabel={t("positions.clearSearch")}
        suggestions={suggestions ? <PositionSuggestions {...suggestions} /> : undefined}
      />
      <FilterBar appliedQueryKey={state.appliedQueryKey} disabled={disabled} data-testid="position-filter-scroll" aria-label={t("positions.filterByType")} onReset={state.canReset ? state.resetFilters : undefined}
        more={{
          count: Number(state.past) + Number(state.positionType !== "all") + Number(Boolean(state.addedSince)),
          children: (
            <SwitchField
              id={pastId}
              label={t("positions.pastPositions")}
              checked={state.past}
              onCheckedChange={state.setPast}
            />
          ),
        }}
      >
        <NewlyAddedFilterButton
          value={state.addedSince}
          onValueChange={state.setAddedSince}
          onClear={state.clearNew}
        />
        {POSITION_TYPES.map((positionType) => (
          <Button
            activation="click"
            key={positionType}
            size="sm"
            variant={state.positionType === positionType ? "primary" : "outline"}
            aria-pressed={state.positionType === positionType}
            onClick={() => state.setPositionType(state.positionType === positionType ? "all" : positionType)}
          >
            {t(`positions.types.${positionType}`)}
          </Button>
        ))}
      </FilterBar>
    </PageHeader>
  );
}
