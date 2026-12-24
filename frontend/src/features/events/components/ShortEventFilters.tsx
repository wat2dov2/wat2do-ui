import { useTranslation } from "react-i18next";
import { DateFilterSelect } from "@/features/events/components/DateFilterSelect";
import { EventViewSelect } from "@/features/events/components/EventViewSelect";
import type { useSearch } from "@/features/search";
import { LocationFilter } from "@/features/search/components/LocationFilter";
import { MoreFilterGroups } from "@/features/search/components/MoreFilterGroups";
import { MoreFiltersButton } from "@/features/search/components/MoreFiltersButton";
import { drawerFiltersOn, showOnlyFilters } from "@/features/search/lib/drawerFilters";
import { FilterBar } from "@/shared/layout/filter-bar";
import { useUIStore } from "@/shared/store/ui.store";
import type { EventBrowseView } from "@/shared/types";
import { Button } from "@/shared/ui/button";

interface ShortEventFiltersProps {
  filters: ReturnType<typeof useSearch>;
  school: string;
  view: EventBrowseView;
  onViewChange: (view: EventBrowseView) => void;
  profileCompleted: boolean;
  requestGoing: (turnOn: () => void) => void;
  goingPending: boolean;
  eventStatsReady: boolean;
  disabled: boolean;
  appliedQueryKey: string;
}

/**
 * The events page's short filter row: the view, the day, the place, Free food
 * and More, whose drawer holds every other filter. One switched on there shows
 * in the row too, until a tap turns it off.
 */
export function ShortEventFilters({
  filters,
  school,
  view,
  onViewChange,
  profileCompleted,
  requestGoing,
  goingPending,
  eventStatsReady,
  disabled,
  appliedQueryKey,
}: ShortEventFiltersProps) {
  const { t, i18n } = useTranslation();
  const drawerOpen = useUIStore((s) => s.showFilterDropdown);
  const setDrawerOpen = useUIStore((s) => s.setShowFilterDropdown);
  const showOnly = showOnlyFilters(filters, { profileCompleted, requestGoing, t });
  const on = drawerFiltersOn(filters, showOnly, { t, language: i18n.language || "en-US" });
  const emailed = filters.emailedEventIds.length > 0;

  return (
    <FilterBar
      appliedQueryKey={appliedQueryKey}
      disabled={disabled}
      refreshKey={`${view}:${emailed}:${on.map((filter) => filter.key).join(",")}`}
      data-testid="event-quick-filter-scroll"
      onReset={filters.canReset ? filters.resetFilters : undefined}
      beside={(
        <MoreFiltersButton short open={drawerOpen} onOpenChange={setDrawerOpen} filterCount={on.length}>
          {drawerOpen ? (
            <MoreFilterGroups
              school={school}
              filters={filters}
              showOnly={showOnly}
              goingPending={goingPending}
              eventStatsReady={eventStatsReady}
            />
          ) : null}
        </MoreFiltersButton>
      )}
    >
      <EventViewSelect value={view} onChange={onViewChange} />
      {emailed ? (
        <Button activation="click" variant="primary" size="sm" onClick={filters.clearEmailedEvents} aria-pressed>
          {t("settings.notifications.morningEmail")}
        </Button>
      ) : null}
      <DateFilterSelect school={school} value={filters.dateFilter} customDate={filters.customDate} onChange={filters.setDateFilter} />
      <LocationFilter options={filters.locationOptions} selected={filters.selectedLocations} onChange={filters.setSelectedLocations} />
      <Button
        activation="click"
        variant={filters.freeFood ? "primary" : "outline"}
        size="sm"
        onClick={() => filters.setFreeFood(!filters.freeFood)}
        aria-pressed={filters.freeFood}
      >
        {t("filters.freeFoodOnCampus")}
      </Button>
      {on.map((filter) => (
        <Button
          activation="click"
          key={filter.key}
          variant="primary"
          size="sm"
          aria-pressed
          onClick={(event) => {
            // The chip leaves the row, so the keyboard goes on from the one before it.
            const before = event.currentTarget.previousElementSibling;
            if (before instanceof HTMLElement) before.focus({ preventScroll: true });
            filter.turnOff();
          }}
        >
          <span className="max-w-40 truncate">{filter.label}</span>
        </Button>
      ))}
    </FilterBar>
  );
}
