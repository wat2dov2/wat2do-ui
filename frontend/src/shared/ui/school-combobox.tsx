import { useCallback, useMemo } from "react";
import { useTranslation } from "react-i18next";
import {
  SearchCombobox,
  type SearchComboboxVariant,
} from "@/shared/ui/search-combobox";
import { Highlighter } from "@/shared/ui/highlighter";
import { CountryFlag } from "@/shared/ui/country-flag";
import { SchoolIcon } from "@/shared/ui/school-icon";
import { schoolCountry, sortSchoolsByCountry } from "@/shared/campus/campusLocations";
import { DEFAULT_SCHOOL, resolveSchool } from "@/shared/constants/schools";
import type { SchoolSummary } from "@/shared/api/schools.api";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { schoolSearchTerms } from "@/shared/lib/schoolSearch";
import { useQuickUi } from "@/shared/store/quickUi.store";

/** The choice of every school: it has no slug, so it filters nothing. */
const everySchool = (name: string): SchoolSummary => ({
  slug: "", name, primary_color: "", secondary_color: "", timezone: "", language: "en",
});

interface SchoolComboboxProps {
  value: string;
  onChange: (value: string) => void;
  id?: string;
  placeholder?: string;
  /** Offers every school at once, as the empty value, under this name. */
  allLabel?: string;
  variant?: SearchComboboxVariant;
  align?: "start" | "center" | "end";
  contentClassName?: string;
  triggerClassName?: string;
  showHighlight?: boolean;
}

export function SchoolCombobox({
  value,
  onChange,
  id,
  allLabel,
  placeholder = allLabel,
  variant = "nav",
  align = "start",
  contentClassName,
  triggerClassName,
  showHighlight = true,
}: SchoolComboboxProps) {
  const { t, i18n } = useTranslation();
  const { schools, getSchoolName } = useSchoolDirectory();
  const byCountry = useQuickUi();

  // The trigger names the chosen school, or the default school when nothing is
  // chosen and there is no placeholder; only a named school gets its mark.
  const displaySchool = value || (placeholder ? null : DEFAULT_SCHOOL);

  const displayValue = useMemo(() => {
    if (value) return getSchoolName(value);
    if (placeholder) return placeholder;
    return getSchoolName(DEFAULT_SCHOOL);
  }, [getSchoolName, placeholder, value]);

  const items = useMemo(
    () => (byCountry ? sortSchoolsByCountry(schools, value || DEFAULT_SCHOOL) : schools),
    [byCountry, schools, value],
  );
  const countryNames = useMemo(
    () => new Intl.DisplayNames([i18n.language], { type: "region" }),
    [i18n.language],
  );
  const getCountryName = useCallback((school: SchoolSummary) => {
    const country = schoolCountry(school.slug);
    return country && countryNames.of(country);
  }, [countryNames]);

  // The school's own pair, not the app's: this is the one place in the nav that
  // names where you are, so it is marked in that school's colour and inked in
  // the colour that school pairs with it.
  const renderTriggerLabel =
    variant === "nav" && showHighlight
      ? (label: string) => (
          <Highlighter
            color="var(--school-marker)"
            className="block min-w-0 flex-1 truncate font-bold text-school-marker-foreground"
          >
            {label}
          </Highlighter>
        )
      : undefined;

  return (
    <SearchCombobox<SchoolSummary>
      selectedKey={value}
      onSelect={(school) => onChange(school.slug)}
      items={items}
      allOption={allLabel ? everySchool(allLabel) : undefined}
      getKey={(school) => school.slug}
      getLabel={(school) => school.name}
      getSearchTerms={schoolSearchTerms}
      getGroupLabel={byCountry ? getCountryName : undefined}
      renderGroupIcon={(school) => <CountryFlag country={schoolCountry(school.slug)} />}
      displayValue={displayValue}
      isPlaceholder={!value && Boolean(placeholder)}
      renderTriggerLabel={renderTriggerLabel}
      triggerIcon={displaySchool ? <SchoolIcon school={resolveSchool(displaySchool)} /> : undefined}
      renderItemIcon={(school) => (school.slug ? <SchoolIcon school={school.slug} /> : null)}
      // Each row starts with its crest; the selected school is marked by its highlight alone.
      showSelectedCheck={false}
      variant={variant}
      align={align}
      id={id}
      searchPlaceholder={t("schools.searchPlaceholder")}
      emptyLabel={t("schools.noSchoolFound")}
      contentClassName={contentClassName}
      triggerClassName={triggerClassName}
    />
  );
}
