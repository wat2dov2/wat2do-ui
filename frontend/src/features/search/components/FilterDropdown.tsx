import { useTranslation } from "react-i18next";
import { FormSection } from "@/shared/layout/form-section";
import {
  VisualFilters,
  type VisualFilterControls,
} from "@/features/search/components/VisualFilters";

interface FilterDropdownProps {
  school: string;
  filters: VisualFilterControls;
}

export function FilterDropdown({
  school,
  filters,
}: FilterDropdownProps) {
  const { t } = useTranslation();

  return (
    <FormSection title={t("filters.filtersHeader")}>
      <VisualFilters
        school={school}
        filters={filters}
      />
    </FormSection>
  );
}
