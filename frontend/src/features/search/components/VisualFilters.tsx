import { useId, useMemo, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { FilterSection } from "@/features/search/components/FilterSection";
import { MultiSelect } from "@/shared/ui/multi-select";
import { SwitchField } from "@/shared/ui/switch-field";
import { Input } from "@/shared/ui/input";
import { Stack } from "@/shared/layout/stack";
import { LocationPicker } from "@/features/search/components/LocationFilter";
import type { LocationOption } from "@/features/search/api/searchService";
import { PriceRangeFields } from "@/features/search/components/PriceFilter";
import { StartFromFields, type StartFromControls } from "@/features/search/components/StartFromFields";
import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

interface SingleValueFilterInputProps {
  value: string;
  onChange: (value: string[]) => void;
  placeholder: string;
}

function SingleValueFilterInput({ value, onChange, placeholder }: SingleValueFilterInputProps) {
  return (
    <Input
      type="text"
      placeholder={placeholder}
      value={value}
      onChange={(event) => {
        const nextValue = event.target.value;
        onChange(nextValue.trim() ? [nextValue] : []);
      }}
    />
  );
}

export interface VisualFilterControls extends StartFromControls {
  selectedLocations: string[];
  setSelectedLocations: (locations: string[]) => void;
  locationOptions: readonly LocationOption[];
  selectedFoods: string[];
  setSelectedFoods: (foods: string[]) => void;
  selectedDays: string[];
  setSelectedDays: (days: string[]) => void;
  dayOptions: Array<{ id: string; label: string }>;
  toggleDay: (id: string) => void;
  minPrice: string;
  setMinPrice: (value: string) => void;
  maxPrice: string;
  setMaxPrice: (value: string) => void;
  registration: boolean;
  setRegistration: (value: boolean) => void;
  selectedClubs: string[];
  setSelectedClubs: (value: string[]) => void;
}

interface FilterGroupProps {
  filters: VisualFilterControls;
}

interface VisualFiltersProps extends FilterGroupProps {
  school: string;
}

/** Start date and time: applied at "now" by default, and only marked once the reader moves it. */
export function StartFromGroup({ school, filters }: VisualFiltersProps) {
  const { t } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  return (
    <FilterSection
      title={t("filters.startsFrom")}
      indicator={filters.startFrom !== START_FROM_NOW ? "1" : undefined}
      onClear={() => filters.setStartFrom(START_FROM_NOW)}
    >
      <StartFromFields
        startFrom={filters.startFrom}
        setStartFrom={filters.setStartFrom}
        startNowMs={filters.startNowMs}
        timeZone={getSchoolTimezone(school)}
      />
    </FilterSection>
  );
}

/** A food by name, with `anyFood` above it when any food at all can be asked for here too. */
export function FoodGroup({ filters, anyFood }: FilterGroupProps & {
  anyFood?: { on: boolean; clear: () => void; control: ReactNode };
}) {
  const { t } = useTranslation();
  const count = filters.selectedFoods.length + Number(anyFood?.on ?? false);
  return (
    <FilterSection
      title={t("filters.food")}
      indicator={count > 0 ? `${count}` : undefined}
      onClear={() => {
        filters.setSelectedFoods([]);
        anyFood?.clear();
      }}
    >
      {anyFood?.control}
      <SingleValueFilterInput
        value={filters.selectedFoods[0] ?? ""}
        onChange={filters.setSelectedFoods}
        placeholder={t("filters.searchFood")}
      />
    </FilterSection>
  );
}

export function DayOfWeekGroup({ filters }: FilterGroupProps) {
  const { t } = useTranslation();
  const dayValues = useMemo(
    () => filters.dayOptions.map((o) => o.id),
    [filters.dayOptions],
  );
  const dayLabels = useMemo(
    () => new Map(filters.dayOptions.map((o) => [o.id, o.label])),
    [filters.dayOptions],
  );
  return (
    <FilterSection
      title={t("filters.dayOfWeek")}
      indicator={
        filters.selectedDays.length > 0
          ? `${filters.selectedDays.length}`
          : undefined
      }
      onClear={() => filters.setSelectedDays([])}
    >
      <MultiSelect
        options={dayValues}
        selected={filters.selectedDays}
        onToggle={filters.toggleDay}
        getLabel={(id) => dayLabels.get(id) ?? id}
      />
    </FilterSection>
  );
}

export function ClubGroup({ filters }: FilterGroupProps) {
  const { t } = useTranslation();
  return (
    <FilterSection
      title={t("filters.club", "Club")}
      indicator={
        filters.selectedClubs[0]?.trim()
          ? "1"
          : undefined
      }
      onClear={() => filters.setSelectedClubs([])}
    >
      <SingleValueFilterInput
        value={filters.selectedClubs[0] ?? ""}
        onChange={filters.setSelectedClubs}
        placeholder={t("filters.searchClub")}
      />
    </FilterSection>
  );
}

/** The price range, with `children` above it (a one-tap Free). */
export function PriceGroup({ filters, children }: FilterGroupProps & { children?: ReactNode }) {
  const { t } = useTranslation();
  const activePriceFilterCount =
    Number(Boolean(filters.minPrice)) + Number(Boolean(filters.maxPrice));
  return (
    <FilterSection
      title={t("filters.price")}
      indicator={
        activePriceFilterCount > 0
          ? String(activePriceFilterCount)
          : undefined
      }
      onClear={() => {
        filters.setMinPrice("");
        filters.setMaxPrice("");
      }}
    >
      {children}
      <PriceRangeFields minPrice={filters.minPrice} maxPrice={filters.maxPrice} setMinPrice={filters.setMinPrice} setMaxPrice={filters.setMaxPrice} />
    </FilterSection>
  );
}

/** The switch is its own clear control. */
export function RegistrationGroup({ filters }: FilterGroupProps) {
  const { t } = useTranslation();
  const registrationId = useId();
  return (
    <SwitchField
      id={registrationId}
      label={t("filters.registration")}
      checked={filters.registration}
      onCheckedChange={(checked) => filters.setRegistration(checked === true)}
    />
  );
}

export function VisualFilters({ school, filters }: VisualFiltersProps) {
  const { t } = useTranslation();

  return (
    <Stack gap={6}>
      <StartFromGroup school={school} filters={filters} />

      {/* Location Filter: the same searchable list of places as the filter row's chip. */}
      <FilterSection
        title={t("filters.location")}
        indicator={filters.selectedLocations.length > 0 ? `${filters.selectedLocations.length}` : undefined}
        onClear={() => filters.setSelectedLocations([])}
      >
        <LocationPicker
          framed
          options={filters.locationOptions}
          selected={filters.selectedLocations}
          onChange={filters.setSelectedLocations}
        />
      </FilterSection>

      <FoodGroup filters={filters} />
      <DayOfWeekGroup filters={filters} />
      <ClubGroup filters={filters} />
      <PriceGroup filters={filters} />
      <RegistrationGroup filters={filters} />
    </Stack>
  );
}
