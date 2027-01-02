import { useCallback, useDeferredValue, useEffect, useMemo, useState } from "react";
import { flushSync } from "react-dom";
import { useQuery } from "@tanstack/react-query";
import { useShallow } from "zustand/react/shallow";
import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";
import { useDiscoveryQueryTracking } from "@/shared/hooks/useDiscoveryQueryTracking";
import { storeStatesToFilterState, useSearchStore, useSearch } from "@/features/search";
import {
  EMPTY_FILTER_STATE,
  feedFilterAvailability,
  isSameFilterState,
  resolveStartFromMs,
} from "@/features/search/api/filterService";
import { isInHostScope, openNonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { usePreviewEvents } from "@/features/events/hooks/usePreviewEvents";
import { useEventStats } from "@/features/events/hooks/useEventStats";
import {
  useCurrentTime,
  useGoingEvents,
} from "@/features/events/hooks/useGoingEvents";
import { controlBox } from "@/shared/config/controlBox";
import { START_FROM_NOW } from "@/shared/constants/eventFilters";
import { resolveSchool } from "@/shared/constants/schools";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { useKeptFilters } from "@/shared/store/keptFilters";
import type { Event } from "@/shared/types";
import { getUniqueEvents } from "@/shared/utils/event";
import { hasActiveEventOccurrence } from "@/shared/utils/date";
import i18n from "@/shared/lib/i18n";
import {
  eventFeedQueryOptions,
  pastEventsQueryOptions,
  newestAnnouncedEvent,
} from "@/features/events/api/events.api";
import { keepDrawnEvents, type EventFeedFirstScreen } from "@/features/events/lib/eventFeedFirstScreen";
import { buildEventHighlights, withoutNonClubEvents } from "@/features/events/lib/eventHighlights";

const NO_EVENTS: Event[] = [];

interface UseEventsPageDataOptions {
  /** The server's first screen of the feed, or null when it could not read the feed. */
  firstScreen: EventFeedFirstScreen | null;
  initialSchool: string;
}

/** What the page lists for the reader's query. */
export interface EventListing {
  /** The events to show, in order. */
  events: Event[];
  /** How many events the list holds: the page's count. */
  total: number;
  /**
   * False while `events` is only the server's first screen of the default list;
   * the map, the calendar and the drawer's arrows wait for the rest.
   */
  complete: boolean;
}

/**
 * Hook that aggregates data orchestration for the EventsPageContainer:
 * the school's feed, going events, client-side counts overlay,
 * search/filters, and derived ordered events.
 */
export function useEventsPageData({
  firstScreen: serverFirstScreen,
  initialSchool,
}: UseEventsPageDataOptions) {
  const schoolFilter = resolveSchool(initialSchool);
  // The search, filters and view the reader left on this school's page come back before it paints.
  useKeptFilters(useSearchStore, schoolFilter);
  // The complete feed comes from the edge right after the page paints. Until it
  // arrives, the server's first screen stands in for the start of the default list,
  // so a failed read is retried quietly (React Query's backoff) before the page says so.
  const query = useQuery({
    ...eventFeedQueryOptions(schoolFilter),
    retry: controlBox.clientCache.eventFeedRetries,
  });
  // The swap from the first screen to the complete feed redraws the page; React
  // does it in the background, in pieces, so the page stays responsive meanwhile
  // (on a phone it blocked for over a second in one task).
  const drawnFeed = useDeferredValue(query.data);
  // A scrolling page leaves the background little time: on a phone the swap then took up to
  // 1.5 s, while a fast reader is past the first screen's cards in 1.2 s (2027-01-01). So from
  // the first scroll on it is drawn at once.
  const scrollStarted = useScrollStarted(serverFirstScreen !== null && drawnFeed === undefined);
  const loadedFeed = drawnFeed ?? (scrollStarted ? query.data : undefined);
  const feed = useMemo(
    () => keepDrawnEvents(loadedFeed, serverFirstScreen),
    [loadedFeed, serverFirstScreen],
  );
  const firstScreen = feed ? null : serverFirstScreen;
  const events = feed?.items ?? firstScreen?.events ?? NO_EVENTS;
  const isLoading = query.isLoading && firstScreen === null;
  // With nothing to show, a failed read is the page's error. Behind the first screen
  // it only stops what waits for the rest, which then offers to try again.
  const error = query.isLoadingError && firstScreen === null ? i18n.t("events.loadFailed") : null;
  const restLoadFailed = query.isLoadingError && firstScreen !== null;
  const { data: goingSelections = [], isSuccess: goingEventsReady } = useGoingEvents();
  const currentTimeMs = useCurrentTime();
  const goingEventIds = useMemo(
    () => goingSelections.map((selection) => selection.event_id),
    [goingSelections],
  );
  const { data: eventStatsData, isSuccess: eventStatsReady } = useEventStats(schoolFilter);
  const eventStats = eventStatsReady ? (eventStatsData ?? {}) : null;

  const queryRevision = useSearchStore((state) => state.queryRevision);
  // Which events are still on (and which calendar chips apply) is decided at this
  // time, not every minute: an event ending while the reader scrolls would pull the
  // whole grid up under them. It moves on with the reader's next query or visit.
  const listTimeMs = useListTime(currentTimeMs, queryRevision);
  // The start filter decides what is listed. A start before now reaches events the
  // snapshot does not hold, so those are read from the API, narrowed by the query.
  const { getSchoolTimezone, schoolBySlug } = useSchoolDirectory();
  const startFrom = useSearchStore((state) => state.startFrom);
  const storedQuery = useSearchStore(useShallow(storeStatesToFilterState));
  const startMs = resolveStartFromMs(startFrom, listTimeMs, getSchoolTimezone(schoolFilter));
  const readsPast = startFrom !== START_FROM_NOW && (startMs === null || listTimeMs === null || startMs < listTimeMs);
  const pastQuery = useQuery({
    ...pastEventsQueryOptions(schoolFilter, storedQuery, readsPast && startMs !== null ? new Date(startMs).toISOString() : null),
    enabled: readsPast,
  });
  const pastEvents = readsPast ? pastQuery.data : undefined;
  // Campus events not open to everyone yet join the list alone, once the feed is complete: the "new" line,
  // the highlights and the counts beside them are cut from the feed.
  const previewEvents = usePreviewEvents(schoolFilter);
  const listedEvents = useMemo(
    () => {
      const listed = feed && previewEvents.length > 0 ? [...events, ...previewEvents] : events;
      return pastEvents ? getUniqueEvents([...listed, ...pastEvents]) : listed;
    },
    [events, feed, previewEvents, pastEvents],
  );
  // The snapshot's events still on at the list's time, whatever the start filter
  // reaches: the "new" line, the highlights and their map only ever show these.
  const upcomingEvents = useMemo(
    () => listTimeMs === null ? events : events.filter((event) => hasActiveEventOccurrence(event, listTimeMs)),
    [events, listTimeMs],
  );
  const filterAvailability = useMemo(
    () => feed ? feedFilterAvailability(feed.items, schoolFilter) : firstScreen?.filterAvailability ?? null,
    [feed, firstScreen, schoolFilter],
  );

  const filters = useSearch({
    events: listedEvents,
    availability: filterAvailability,
    goingEventIds,
    goingCounts: eventStats,
    school: schoolFilter,
    // Until the browser clock starts, the time the data was cut decides which
    // calendar chips show, so the server's filter row already has them.
    currentTimeMs: listTimeMs ?? (feed ? feed.generated_at : firstScreen?.listedAtMs) ?? null,
  });

  const orderedEvents = useMemo(
    () => getUniqueEvents(filters.filteredEvents),
    [filters.filteredEvents],
  );
  // Cut from the complete feed once it arrives, at the list's own time, so the
  // highlights change only when the list does; until then, the server's cut.
  const highlightsTimeMs = listTimeMs ?? feed?.generated_at ?? serverFirstScreen?.listedAtMs ?? null;
  const { nonClubs, hostScope } = filters;
  // The server cut the first screen by the hosts it knows are not clubs, not by those told to this reader alone.
  const firstScreenKnowsHosts = nonClubs === null || openNonClubHosts(schoolBySlug.get(schoolFilter)) !== null;
  const highlights = useMemo(
    () => feed
      ? highlightsTimeMs === null ? null : buildEventHighlights(upcomingEvents, highlightsTimeMs, nonClubs)
      : firstScreen ? withoutNonClubEvents(firstScreen.highlights, nonClubs) : null,
    [feed, firstScreen, highlightsTimeMs, upcomingEvents, nonClubs],
  );
  // Of the events the reader's host choice lists, since selecting it searches the list.
  const latestAddedEvent = useMemo(
    () => feed
      ? highlightsTimeMs === null ? null : newestAnnouncedEvent(
        upcomingEvents.filter((event) => isInHostScope(event, hostScope, nonClubs)),
        highlightsTimeMs,
      )
      : firstScreenKnowsHosts ? firstScreen?.latestAddedEvent ?? null : null,
    [feed, firstScreen, firstScreenKnowsHosts, highlightsTimeMs, upcomingEvents, hostScope, nonClubs],
  );

  const appliedFilterState = storeStatesToFilterState(filters);
  const { searchQuery, ...appliedFilters } = appliedFilterState;
  useDiscoveryQueryTracking({
    school: schoolFilter,
    surface: "events",
    search_query: searchQuery,
    filters: appliedFilters,
  }, queryRevision);

  // The first screen holds only the start of the default list, so any other
  // query waits for the complete feed rather than show a partial answer, and a
  // start before now waits for the past events it reaches too.
  const listing: EventListing | null = feed && (!readsPast || pastEvents)
    ? { events: orderedEvents, total: filters.filteredEvents.length, complete: true }
    // One that counts every host's events as clubs' leaves the host choice waiting for the complete feed too.
    : firstScreen && firstScreenKnowsHosts && isSameFilterState(appliedFilterState, EMPTY_FILTER_STATE)
      ? { events: orderedEvents, total: firstScreen.total, complete: false }
      : null;
  const pastLoadFailed = readsPast && pastQuery.isLoadingError;

  const refreshEvents = useCallback(() => {
    void query.refetch();
    if (pastQuery.isError) void pastQuery.refetch();
  }, [query, pastQuery]);

  return {
    // Moves only with the reader's own query: kept filters coming back, or a stale choice dropped, are none.
    appliedQueryKey: String(queryRevision),
    currentTimeMs,
    isLoading,
    error,
    /** The rest of the feed, or the past events asked for, failed to load; what is shown stays usable. */
    restLoadFailed: restLoadFailed || pastLoadFailed,
    /** The feed is being read again (Try again). */
    isRefreshing: query.isFetching || pastQuery.isFetching,
    refreshEvents,
    eventStats,
    goingEventsReady,
    latestAddedEvent,
    /** Whether what names the newest event has been read. */
    latestAddedKnown: Boolean(feed) || (firstScreen !== null && firstScreenKnowsHosts),
    /** When the school's feed was read: the complete feed's snapshot, else the server's first screen. */
    updatedAtMs: feed?.generated_at ?? serverFirstScreen?.listedAtMs ?? null,
    filters,
    /** Null while the reader's results wait for the complete feed. */
    listing,
    /** The featured and carousel rows; null while the feed loads with no first screen. */
    highlights,
    /** Every event the page holds, past events the start filter reached included. */
    allEvents: listedEvents,
  };
}

/** Whether the reader scrolled the page while it was `waiting`. */
function useScrollStarted(waiting: boolean): boolean {
  const [started, setStarted] = useState(false);
  useEffect(() => {
    if (!waiting || started) return;
    const root = document.querySelector(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
    if (!root) return;
    const start = () => flushSync(() => setStarted(true));
    root.addEventListener("scroll", start, { passive: true, once: true });
    return () => root.removeEventListener("scroll", start);
  }, [waiting, started]);
  return started;
}

/**
 * The time the list is drawn at: the browser clock's first reading, then a fresh
 * reading whenever the reader changes their query (`revision`) or comes back to the
 * tab. Between those it holds still, so the list never reshapes on its own.
 */
function useListTime(nowMs: number | null, revision: number): number | null {
  const [list, setList] = useState<{ revision: number; timeMs: number | null }>({ revision, timeMs: nowMs });
  if (nowMs !== null && (list.timeMs === null || list.revision !== revision)) {
    setList({ revision, timeMs: nowMs });
  }
  useEffect(() => {
    const refresh = () => {
      if (document.visibilityState === "visible") {
        setList((current) => ({ ...current, timeMs: Date.now() }));
      }
    };
    document.addEventListener("visibilitychange", refresh);
    return () => document.removeEventListener("visibilitychange", refresh);
  }, []);
  return list.timeMs;
}
