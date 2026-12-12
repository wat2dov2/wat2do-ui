import { useTranslation } from "react-i18next";
import { isEventBrowseView } from "@/shared/constants/eventFilters";
import { KEPT_FILTERS_PENDING_HIDDEN } from "@/shared/lib/keptFiltersInitScript";
import type { EventBrowseView } from "@/shared/types";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/shared/ui/select";

export function EventViewSelect({ value, onChange }: { value: EventBrowseView; onChange: (view: EventBrowseView) => void }) {
  const { t } = useTranslation();
  return (
    <Select value={value} onValueChange={view => {
      if (isEventBrowseView(view)) onChange(view);
    }}>
      <SelectTrigger size="sm" data-activation="click" aria-label={t("events.views.label")}>
        {/* The server names the default view; while a kept view may still replace it, the name stays hidden. */}
        <SelectValue><span className={KEPT_FILTERS_PENDING_HIDDEN}>{t(`events.views.${value}`)}</span></SelectValue>
      </SelectTrigger>
      <SelectContent>
        <SelectItem value="grid">{t("events.views.grid")}</SelectItem>
        <SelectItem value="map">{t("events.views.map")}</SelectItem>
        <SelectItem value="calendar">{t("events.views.calendar")}</SelectItem>
      </SelectContent>
    </Select>
  );
}
