import { useTranslation } from "react-i18next";
import { FilterSection } from "@/features/search/components/FilterSection";
import { FreeOnlyButton } from "@/features/search/components/PriceFilter";
import {
  ClubGroup,
  DayOfWeekGroup,
  FoodGroup,
  PriceGroup,
  RegistrationGroup,
  StartFromGroup,
} from "@/features/search/components/VisualFilters";
import type { useSearch } from "@/features/search/hooks/useSearch";
import type { DrawerFilter } from "@/features/search/lib/drawerFilters";
import { DEFAULT_HOST_SCOPE, EVENT_HOST_SCOPES } from "@/shared/constants/eventFilters";
import { FormSection } from "@/shared/layout/form-section";
import { Stack } from "@/shared/layout/stack";
import type { EventHostScope } from "@/shared/types";
import { Input } from "@/shared/ui/input";
import { MultiSelect } from "@/shared/ui/multi-select";

const HAS_FOOD = "hasFood";

interface MoreFilterGroupsProps {
  school: string;
  filters: ReturnType<typeof useSearch>;
  showOnly: readonly DrawerFilter[];
  /** The reader's going list is still loading, so its chip waits. */
  goingPending: boolean;
  /** Going counts have loaded, so the minimum-going filter can apply. */
  eventStatsReady: boolean;
}

/** Every filter the short row leaves out, in short groups, each filter once. */
export function MoreFilterGroups({ school, filters, showOnly, goingPending, eventStatsReady }: MoreFilterGroupsProps) {
  const { t } = useTranslation();
  const showOnlyByKey = new Map(showOnly.map((filter) => [filter.key, filter]));
  const showOnlyOn = showOnly.filter((filter) => filter.on);
  const categoryLabels = new Map(filters.categoryOptions.map((category) => [category.id, category.label]));

  return (
    <FormSection title={t("common.moreFilters")}>
      <Stack gap={6}>
        <FilterSection
          title={t("filters.showOnly")}
          indicator={showOnlyOn.length > 0 ? `${showOnlyOn.length}` : undefined}
          onClear={() => showOnlyOn.forEach((filter) => filter.toggle())}
        >
          <MultiSelect
            options={showOnly.map((filter) => filter.key)}
            selected={showOnlyOn.map((filter) => filter.key)}
            onToggle={(key) => showOnlyByKey.get(key)?.toggle()}
            getLabel={(key) => showOnlyByKey.get(key)?.label ?? key}
            isDisabled={(key) => key === "going" && goingPending}
          />
        </FilterSection>

        <FilterSection
          title={t("filters.category")}
          indicator={filters.selectedCategories.length > 0 ? `${filters.selectedCategories.length}` : undefined}
          onClear={() => filters.setSelectedCategories([])}
        >
          <MultiSelect
            options={[...categoryLabels.keys()]}
            selected={filters.selectedCategories}
            onToggle={filters.toggleCategory}
            getLabel={(id) => categoryLabels.get(id) ?? id}
          />
        </FilterSection>

        <FoodGroup
          filters={filters}
          anyFood={{
            on: filters.hasFoodFilter,
            clear: () => filters.setHasFoodFilter(false),
            control: (
              <MultiSelect
                options={[HAS_FOOD]}
                selected={filters.hasFoodFilter ? [HAS_FOOD] : []}
                onToggle={() => filters.setHasFoodFilter(!filters.hasFoodFilter)}
                getLabel={() => t("filters.hasFood")}
              />
            ),
          }}
        />

        <PriceGroup filters={filters}>
          <div>
            <FreeOnlyButton
              minPrice={filters.minPrice}
              maxPrice={filters.maxPrice}
              setMinPrice={filters.setMinPrice}
              setMaxPrice={filters.setMaxPrice}
            />
          </div>
        </PriceGroup>

        <DayOfWeekGroup filters={filters} />
        <StartFromGroup school={school} filters={filters} />

        <FilterSection
          title={t("events.minimumGoing")}
          indicator={filters.minGoing > 0 ? "1" : undefined}
          onClear={() => filters.setMinGoing(0)}
        >
          <Input
            format="integer"
            aria-label={t("events.minimumGoing")}
            placeholder="0"
            disabled={!eventStatsReady}
            value={filters.minGoing || ""}
            onChange={(event) => filters.setMinGoing(Number(event.currentTarget.value))}
          />
        </FilterSection>

        {filters.nonClubs !== null ? (
          <FilterSection
            title={t("filters.hostScope.label")}
            indicator={filters.hostScope !== DEFAULT_HOST_SCOPE ? "1" : undefined}
            onClear={() => filters.setHostScope(DEFAULT_HOST_SCOPE)}
          >
            <MultiSelect
              options={[...EVENT_HOST_SCOPES]}
              selected={[filters.hostScope]}
              onToggle={(scope) => filters.setHostScope(scope as EventHostScope)}
              getLabel={(scope) => t(`filters.hostScope.${scope}`)}
            />
          </FilterSection>
        ) : null}

        <ClubGroup filters={filters} />
        <RegistrationGroup filters={filters} />
      </Stack>
    </FormSection>
  );
}
