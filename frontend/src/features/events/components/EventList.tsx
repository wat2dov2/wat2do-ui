import { useCallback, useMemo, useState, type ReactNode } from "react";
import { ChevronDown, Landmark, Search } from "lucide-react";
import { useTranslation } from "react-i18next";
import { EventCard } from "@/features/events/components/EventCard";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import type { Event } from "@/shared/types";
import { formatCardDate, formatEventDateSectionRange, type EventDateSection } from "@/shared/utils/date";
import { foldCampusEvents, type CampusDayFold, type FoldedDateSectionGroup } from "@/features/events/lib/campusEventFolds";
import { groupEventsByDateSection } from "@/features/events/lib/eventDateSections";
import { EventCardSkeleton } from "@/features/events/components/EventCardSkeleton";
import { DATE_SECTION_HEADING_CLASS, EventListSkeleton } from "@/features/events/components/EventListSkeleton";
import type { EventStats } from "@/features/events/api/events.api";
import { EmptyState } from "@/shared/feedback";
import { Stack } from "@/shared/layout/stack";
import { Button } from "@/shared/ui/button";
import { CARD_GRID_CLASS } from "@/shared/constants/ui";
import { CardEntrance } from "@/shared/ui/card-entrance";
import { useProgressiveList } from "@/shared/hooks/useProgressiveList";
import { controlBox } from "@/shared/config/controlBox";
import { cn } from "@/shared/lib/utils";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import imageDelivery from "../../../../../backend/controlbox/image_delivery.json" with { type: "json" };

const NO_DAYS: ReadonlySet<string> = new Set();

interface EventListProps {
  events: Event[];
  onEventClick?: (event: Event) => void;
  /** Called when the empty-state "Clear filters" button is pressed. */
  onClearFilters?: () => void;
  hasActiveFilters?: boolean;
  /** The start filter is before now, so ended events may be listed; they close the list in a Past section. */
  includePast?: boolean;
  /**
   * Offered beside "Clear filters" when a search or filter finds nothing: lifts
   * the start filter so past events matching the same query load.
   */
  onShowPastEvents?: () => void;
  /** The list holds only the institution's events, which the empty state then says there are none of. */
  institutionalOnly?: boolean;
  /** Offered when nothing is found while the reader's host choice leaves some hosts out: lists everyone's events. */
  onShowAllHosts?: () => void;
  /** `null` until the live stats query succeeds. */
  eventStats: Record<string, EventStats> | null;
  isLoading?: boolean;
  groupByDateSections?: boolean;
  /**
   * The school's hosts that are not clubs, for a list that shows only a few of each day's
   * campus events and folds the rest under one row (`foldCampusEvents`); null
   * for a list that shows every event it holds.
   */
  foldedNonClubs?: NonClubHosts | null;
  /** The reader's query (search, filters, sort); only a change here returns the list to its first batch. */
  resetKey?: string;
  /**
   * The whole list's length while `events` holds only its start (the server's
   * first screen, until the complete feed arrives). The list then keeps the
   * loading row below its first batch and announces the whole count, exactly
   * as the complete list will, so nothing moves when the rest arrives.
   */
  totalCount?: number;
  /** Laid over the list's loading placeholders once the events they wait for have failed to load. */
  loadFailureNotice?: ReactNode;
}

interface EventCardsGridProps {
  events: Event[];
  eventStats: Record<string, EventStats> | null;
  priorityImageIds: ReadonlySet<number>;
  onEventClick?: (event: Event) => void;
}

function EventCardsGrid({
  events,
  eventStats,
  priorityImageIds,
  onEventClick,
}: EventCardsGridProps) {
  return (
    <div data-slot="card-grid" className={CARD_GRID_CLASS}>
      {events.map((event, index) => (
        <CardEntrance
          key={event.id}
          entryKey={`event-${event.id}`}
          index={index}
          role="listitem"
          className="h-full min-w-0"
        >
          <EventCard
            event={event}
            stats={eventStats?.[String(event.id)]}
            imagePriority={priorityImageIds.has(event.id)}
            onEventClick={onEventClick}
          />
        </CardEntrance>
      ))}
    </div>
  );
}

interface CampusDayFoldRowProps {
  fold: CampusDayFold;
  /** The day it folds, for a section that spans several. */
  day: string | null;
  open: boolean;
  onToggle: (key: string) => void;
}

/** The row under a section's cards that opens (or folds again) one day's other campus events. */
function CampusDayFoldRow({ fold, day, open, onToggle }: CampusDayFoldRowProps) {
  const { t, i18n } = useTranslation();
  return (
    <Button
      variant="outline"
      size="lg"
      className="w-full justify-start"
      aria-expanded={open}
      data-slot="campus-day-fold"
      onClick={() => onToggle(fold.key)}
    >
      <Landmark aria-hidden="true" className="text-muted-foreground" />
      {open ? t("events.showFewer") : t("events.moreOnCampus", { number: fold.count.toLocaleString(i18n.language) })}
      {day ? <span className="truncate font-normal text-muted-foreground">{day}</span> : null}
      <ChevronDown aria-hidden="true" className={cn("ml-auto text-muted-foreground transition-transform", open && "rotate-180")} />
    </Button>
  );
}

/**
 * Event list component.
 *
 * Feed ordering happens upstream in `useEventsPageData.orderedEvents`. This
 * component groups by date section afterward while preserving order within
 * each section.
 */
export function EventList({
  events,
  onEventClick,
  onClearFilters,
  hasActiveFilters = false,
  includePast = false,
  onShowPastEvents,
  institutionalOnly = false,
  onShowAllHosts,
  eventStats,
  isLoading = false,
  groupByDateSections = true,
  foldedNonClubs = null,
  resetKey,
  totalCount,
  loadFailureNotice,
}: EventListProps) {
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const { t, i18n } = useTranslation();
  const locale = i18n.language || "en-US";
  const [openCampusDays, setOpenCampusDays] = useState<ReadonlySet<string>>(NO_DAYS);
  const toggleCampusDay = useCallback((key: string) => {
    setOpenCampusDays((days) => {
      const next = new Set(days);
      if (!next.delete(key)) next.add(key);
      return next;
    });
  }, []);
  const dateSectionGroups = useMemo(
    () => {
      if (!groupByDateSections) return [];
      const now = new Date(pageClock());
      return foldCampusEvents(groupEventsByDateSection(events, getSchoolTimezone, now, includePast), foldedNonClubs, openCampusDays, getSchoolTimezone, now);
    },
    [events, foldedNonClubs, getSchoolTimezone, groupByDateSections, includePast, openCampusDays, pageClock],
  );
  const sectionOrderedEvents = useMemo(
    () =>
      groupByDateSections
        ? dateSectionGroups.flatMap((group) => group.events)
        : events,
    [dateSectionGroups, groupByDateSections, events],
  );
  const { visibleItems: visibleEvents, visibleCount: visibleEventCount, hasMore: hasMoreLoaded, loadMoreRef } = useProgressiveList(sectionOrderedEvents, controlBox.eventDiscovery.initialRenderCount, resetKey);
  // Past a first screen, the next cards are still on their way: the loading row stays
  // where the complete list will have it, and fills in once those cards arrive.
  const hasMoreEvents = hasMoreLoaded || (totalCount !== undefined && visibleEventCount < totalCount);
  const visibleDateSectionGroups = useMemo(
    () => {
      let remaining = visibleEventCount;
      const groups: FoldedDateSectionGroup[] = [];
      for (const group of dateSectionGroups) {
        if (remaining <= 0) break;
        const sectionEvents = group.events.slice(0, remaining);
        remaining -= sectionEvents.length;
        // A section's fold rows close it, so they wait for its last card.
        groups.push({ ...group, events: sectionEvents, folds: sectionEvents.length === group.events.length ? group.folds : [] });
      }
      return groups;
    },
    [dateSectionGroups, visibleEventCount],
  );
  const priorityImageIds = useMemo(
    () =>
      new Set(
        visibleEvents
          .slice(0, imageDelivery.first_row_image_count)
          .map((event) => event.id),
      ),
    [visibleEvents],
  );
  const sectionLabel = (section: EventDateSection): string => {
    if (section.kind === "today") return t("events.dateSections.today");
    if (section.kind === "tomorrow") return t("events.dateSections.tomorrow");
    if (section.kind === "past") return t("events.dateSections.past");
    return formatEventDateSectionRange(section.startMs, section.endMs, t, locale);
  };

  // Early returns AFTER all hooks
  if (isLoading) {
    return <EventListSkeleton withDateHeading={groupByDateSections} loadFailureNotice={loadFailureNotice} />;
  }

  // Guard on what will actually render, not on the raw input: date sectioning
  // can drop events, and checking `events.length` here would render a feed of
  // zero cards with no empty state at all. Events still on their way are not an
  // empty list.
  if (sectionOrderedEvents.length === 0 && !hasMoreEvents) {
    return (
      <EmptyState
        icon={<Search />}
        title={
          hasActiveFilters
            ? t("events.noEventsFound")
            : institutionalOnly ? t("events.noInstitutionalEvents") : t("events.noEventsScheduled")
        }
        description={
          hasActiveFilters
            ? t("events.noEventsFoundDesc")
            : institutionalOnly ? t("events.noInstitutionalEventsDesc") : t("events.noEventsScheduledDesc")
        }
        action={
          onShowAllHosts || (hasActiveFilters && (onClearFilters || onShowPastEvents)) ? (
            <Stack direction="horizontal" gap={2} justify="center" wrap>
              {hasActiveFilters && onClearFilters ? (
                <Button variant="outline" onMouseDown={onClearFilters}>
                  {t("events.clearAllFilters")}
                </Button>
              ) : null}
              {hasActiveFilters && onShowPastEvents ? (
                <Button variant="outline" onClick={onShowPastEvents}>
                  {t("events.seePastEvents")}
                </Button>
              ) : null}
              {onShowAllHosts ? (
                <Button variant="outline" onClick={onShowAllHosts}>
                  {t("filters.hostScope.all")}
                </Button>
              ) : null}
            </Stack>
          ) : undefined
        }
        className="py-24"
      />
    );
  }

  return (
    <div className="space-y-5" role="list" aria-label={t("events.resultsLabel", { count: totalCount ?? events.length })}>
      {groupByDateSections ? (
        visibleDateSectionGroups.map((group) => {
          const label = sectionLabel(group.section);
          return (
            <section key={group.key} className="space-y-2.5" aria-label={label}>
              <h2 data-skeleton-key="date-heading" className={DATE_SECTION_HEADING_CLASS}>
                {label}
              </h2>
              <EventCardsGrid
                events={group.events}
                eventStats={eventStats}
                priorityImageIds={priorityImageIds}
                onEventClick={onEventClick}
              />
              {group.folds.map((fold) => (
                <CampusDayFoldRow
                  key={fold.key}
                  fold={fold}
                  day={group.section.kind === "range" ? formatCardDate(fold.first, getSchoolTimezone(fold.first.school), locale, new Date(pageClock())) : null}
                  open={openCampusDays.has(fold.key)}
                  onToggle={toggleCampusDay}
                />
              ))}
            </section>
          );
        })
      ) : (
        <section className="space-y-2.5" aria-label={t("events.upcoming")}>
          <EventCardsGrid
            events={visibleEvents}
            eventStats={eventStats}
            priorityImageIds={priorityImageIds}
            onEventClick={onEventClick}
          />
        </section>
      )}
      {hasMoreEvents ? (
        <div
          ref={loadMoreRef}
          data-testid="event-list-sentinel"
          className={`relative ${CARD_GRID_CLASS}`}
          role="status"
          aria-live="polite"
          aria-label={t("common.loading")}
        >
          {Array.from({ length: 4 }, (_, index) => <EventCardSkeleton key={index} />)}
          {loadFailureNotice}
        </div>
      ) : null}
    </div>
  );
}
