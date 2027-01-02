import { useTranslation } from "react-i18next";
import { DEFAULT_HOST_SCOPE, EVENT_HOST_SCOPES } from "@/shared/constants/eventFilters";
import type { EventHostScope } from "@/shared/types";
import { ChoiceFilter } from "@/shared/ui/choice-filter";

interface HostScopeSelectProps {
  value: EventHostScope;
  onChange: (scope: EventHostScope) => void;
}

/**
 * The host chip of the events and clubs pages' filter rows: whose events, or
 * which organizations, the page lists, the clubs' alone until the reader picks
 * another. Both pages share the one choice (`hostScope` in the search store),
 * which the events page's varsity games chip can widen while it is on
 * (`resolveHostScope`).
 */
export function HostScopeSelect({ value, onChange }: HostScopeSelectProps) {
  const { t } = useTranslation();
  return (
    <ChoiceFilter
      label={t(`filters.hostScope.${value}`)}
      listLabel={t("filters.hostScope.label")}
      options={EVENT_HOST_SCOPES.map((scope) => ({ value: scope, label: t(`filters.hostScope.${scope}`) }))}
      value={value}
      active={value !== DEFAULT_HOST_SCOPE}
      onChange={onChange}
    />
  );
}
