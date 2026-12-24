import { Fragment, lazy, Suspense } from "react";
import { useTranslation } from "react-i18next";
import { PriceFilter, type useSearch } from "@/features/search";
import type { CampusSeasonFilterOption } from "@/features/search/api/filterService";
import { SearchBar } from "@/features/search/components/SearchBar";
import { MoreFiltersButton } from "@/features/search/components/MoreFiltersButton";
import { FilterDropdown } from "@/features/search/components/FilterDropdown";
import { LocationFilter } from "@/features/search/components/LocationFilter";
import { DateFilterSelect } from "@/features/events/components/DateFilterSelect";
import { EventViewSelect } from "@/features/events/components/EventViewSelect";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { useAccountAction } from "@/features/auth/hooks/useSignupPrompt";
import { getEventQuickFilters, START_FROM_NOW } from "@/shared/constants/eventFilters";
import { PageHeader } from "@/shared/layout";
import { hasCampusWorld } from "@/features/events/lib/campusWorlds";
import { FilterBar } from "@/shared/layout/filter-bar";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { useUIStore } from "@/shared/store/ui.store";
import { useSchoolListIntro } from "@/shared/hooks/useSchoolListIntro";
import { Button } from "@/shared/ui/button";
import { HostScopeSelect } from "@/shared/ui/host-scope-select";
import { IntegerFilter } from "@/shared/ui/integer-filter";
import { NewlyAddedFilterButton } from "@/shared/ui/newly-added-filter-button";
import { PageCountHeading } from "@/shared/ui/page-count-heading";
import type { ApiLatestAddedItem } from "@/shared/generated";
import type { Event, EventBrowseView } from "@/shared/types";

const ShortEventFilters = lazy(() =>
  import("@/features/events/components/ShortEventFilters").then((module) => ({ default: module.ShortEventFilters })),
);

// Exam de-stress leaves the season group to sit with the other one-off chips, after the campus seasons.
const EXAM_DESTRESS_SEASON = "exam_destress";

interface EventsPageHeaderProps {
  filters: ReturnType<typeof useSearch>;
  school: string;
  view: EventBrowseView;
  onViewChange: (view: EventBrowseView) => void;
  /** Null while the feed loads. */
  count: number | null;
  /** When the school's feed was read; null in the route's loading state. */
  updatedAtMs: number | null;
  /** The route's loading state draws this header in the page's place. */
  placeholder?: boolean;
  latest: { item: ApiLatestAddedItem; onSelect: () => void } | null;
  currentTimeMs?: number | null;
  disabled: boolean;
  /** Going counts have loaded, so the minimum-going filter can apply. */
  eventStatsReady: boolean;
  goingEventsReady: boolean;
  appliedQueryKey?: string;
  /** Opens an event the search box suggests; absent in the route's loading state, which suggests none. */
  onEventClick?: (event: Event, row: readonly Event[]) => void;
}

/**
 * The events page's heading, search and filter row. The route's loading state
 * renders this same header, so nothing above the feed moves when it arrives.
 */
export function EventsPageHeader({
  filters,
  school,
  view,
  onViewChange,
  count,
  updatedAtMs,
  placeholder,
  latest,
  currentTimeMs,
  disabled,
  eventStatsReady,
  goingEventsReady,
  appliedQueryKey,
  onEventClick,
}: EventsPageHeaderProps) {
  const { t } = useTranslation();
  const quickUi = useQuickUi();
  const { isAuthenticated, profileCompleted } = useAuthState();
  // Going is the reader's own list: a signed-out reader gets the sign-up popup, and it turns on once they sign in.
  const requestGoing = useAccountAction(
    { kind: "goingFilter" },
    { ready: goingEventsReady, isDone: () => filters.goingFilter, resume: () => filters.setGoingFilter(true) },
  );
  const goingPending = isAuthenticated && !goingEventsReady;
  const intro = useSchoolListIntro("events", school, updatedAtMs);
  const showFilterDropdown = useUIStore((s) => s.showFilterDropdown);
  const setShowFilterDropdown = useUIStore((s) => s.setShowFilterDropdown);
  const quickFilters = getEventQuickFilters({
    profileCompleted,
    sportsGameAvailable: filters.sportsGameAvailable,
    hostScopeAvailable: filters.nonClubs !== null,
    emailedEventsListed: filters.emailedEventIds.length > 0,
  });
  const renderSeasonChip = (season: CampusSeasonFilterOption) => (
    <Button activation="click" key={season.id} variant={filters.campusSeasonIds.includes(season.id) ? "primary" : "outline"} size="sm" onClick={() => filters.toggleCampusSeason(season.id)} aria-pressed={filters.campusSeasonIds.includes(season.id)}>
      {season.label}
    </Button>
  );
  const viewQueryKey = `${view}:${appliedQueryKey}`;

  const filterBar = (
    <FilterBar appliedQueryKey={viewQueryKey} disabled={disabled} refreshKey={`${view}:${quickFilters.length}:${filters.categoryOptions.length}:${filters.campusSeasonOptions.map(season => season.id).join(",")}`} data-testid="event-quick-filter-scroll" onReset={filters.canReset ? filters.resetFilters : undefined}>
      <EventViewSelect value={view} onChange={onViewChange} />
      {quickFilters.map(config => {
        switch (config.id) {
          case "emailed":
            return <Button activation="click" key={config.id} variant="primary" size="sm" onClick={filters.clearEmailedEvents} aria-pressed>{t(config.labelKey)}</Button>;
          case "new":
            return <NewlyAddedFilterButton key={config.id} value={filters.addedSince || null} onValueChange={filters.setAddedSince} onClear={() => filters.setAddedSince("")} />;
          case "price":
            return <PriceFilter key={config.id} minPrice={filters.minPrice} maxPrice={filters.maxPrice} setMinPrice={filters.setMinPrice} setMaxPrice={filters.setMaxPrice} />;
          case "campusSeasons":
            return <Fragment key={config.id}>{filters.campusSeasonOptions.filter(season => season.classificationId !== EXAM_DESTRESS_SEASON).map(renderSeasonChip)}</Fragment>;
          case "examDestress":
            return <Fragment key={config.id}>{filters.campusSeasonOptions.filter(season => season.classificationId === EXAM_DESTRESS_SEASON).map(renderSeasonChip)}</Fragment>;
          case "date":
            return <DateFilterSelect key={config.id} school={school} value={filters.dateFilter} customDate={filters.customDate} onChange={filters.setDateFilter} />;
          case "location":
            return <LocationFilter key={config.id} options={filters.locationOptions} selected={filters.selectedLocations} onChange={filters.setSelectedLocations} />;
          case "hostScope":
            return <HostScopeSelect key={config.id} value={filters.hostScope} onChange={filters.setHostScope} />;
          case "moreFilters":
            // Rendered after the category chips, at the row's far right end.
            return null;
          case "minGoing":
            return <IntegerFilter key={config.id} disabled={!eventStatsReady} value={filters.minGoing} active={filters.minGoing > 0} onChange={value => filters.setMinGoing(Number(value))} label={`>${t("events.goingCount", { count: filters.minGoing })}`} inputLabel={t("events.minimumGoing")} />;
          default:
            return <Button activation="click" key={config.id} disabled={config.id === "going" && goingPending} variant={filters[config.value] ? "primary" : "outline"} size="sm" onClick={() => {
              const toggle = () => filters[config.action](!filters[config.value]);
              if (config.id === "going") requestGoing(toggle);
              else toggle();
            }} aria-pressed={filters[config.value]}>
              {t(config.labelKey)}
            </Button>;
        }
      })}
      {filters.categoryOptions.map((category) => (
        <Button
          activation="click"
          key={category.id}
          variant={filters.selectedCategories.includes(category.id) ? "primary" : "outline"}
          size="sm"
          onClick={() => filters.toggleCategory(category.id)}
          aria-pressed={filters.selectedCategories.includes(category.id)}
        >
          {category.label}
        </Button>
      ))}
      {quickFilters.some(config => config.id === "moreFilters") ? (
        <MoreFiltersButton
          open={showFilterDropdown}
          onOpenChange={setShowFilterDropdown}
          filterCount={filters.filterCount}
          onClearFilters={filters.clearAllFilters}
        >
          {showFilterDropdown ? <FilterDropdown school={school} filters={filters} /> : null}
        </MoreFiltersButton>
      ) : null}
    </FilterBar>
  );

  return (
    // A school's 3D campus map runs under the filter bar, whose chips float over it.
    <PageHeader variant="listing" overlaysContent={view === "map" && hasCampusWorld(school)} placeholder={placeholder} {...intro}>
      <PageCountHeading
        count={count}
        label={t(filters.startFrom === START_FROM_NOW ? "events.upcomingEventCount" : "events.eventCount", { count: count ?? 2 })}
        latest={latest}
        currentTimeMs={currentTimeMs}
      />
      <SearchBar
        searchQuery={filters.searchQuery}
        onSearchChange={filters.setSearchQuery}
        onSearchClear={() => filters.setSearchQuery("")}
        suggestions={quickUi && onEventClick ? {
          school,
          hostScope: filters.hostScope,
          nonClubs: filters.nonClubs,
          currentTimeMs: currentTimeMs ?? null,
          onEventClick,
        } : undefined}
      />
      {quickUi ? (
        <Suspense fallback={filterBar}>
          <ShortEventFilters
            filters={filters}
            school={school}
            view={view}
            onViewChange={onViewChange}
            profileCompleted={profileCompleted}
            requestGoing={requestGoing}
            goingPending={goingPending}
            eventStatsReady={eventStatsReady}
            disabled={disabled}
            appliedQueryKey={viewQueryKey}
          />
        </Suspense>
      ) : filterBar}
    </PageHeader>
  );
}
