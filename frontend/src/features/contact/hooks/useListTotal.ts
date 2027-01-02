import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";

import { clubDirectoryQueryOptions } from "@/features/clubs/api/clubs.api";
import { filterClubs } from "@/features/clubs/api/clubService";
import { useNonClubHosts } from "@/features/clubs/hooks/useNonClubHosts";
import { clubsInHostScope, resolveHostScope } from "@/features/clubs/lib/nonClubHosts";
import { eventListFilters, listHostScope, roleListFilters } from "@/features/contact/lib/siteLists";
import type { SiteMessageList } from "@/features/contact/lib/siteMessage";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { usePreviewEvents } from "@/features/events/hooks/usePreviewEvents";
import { buildEventHighlights } from "@/features/events/lib/eventHighlights";
import { filterPositions } from "@/features/positions/api/positionService";
import { pastPositionsQueryOptions, positionDirectoryQueryOptions } from "@/features/positions/api/positions.api";
import { EMPTY_FILTER_STATE, filterStateToStoreValues } from "@/features/search/api/filterService";
import { filterEvents } from "@/features/search/api/searchService";
import { useSearchStore } from "@/features/search/store/search.store";
import { usePageClock } from "@/shared/hooks/usePageClock";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { newlyAddedSince } from "@/shared/utils/date";
import { getQueryClient } from "@/shared/lib/queryClient";

/** Starts reading what a list of `listing` is counted in, so its number is there with the answer. */
export function prefetchList(listing: SiteMessageList["in"], school: string) {
  const queryClient = getQueryClient();
  if (listing === "events") void queryClient.prefetchQuery(eventFeedQueryOptions(school));
  if (listing === "clubs") void queryClient.prefetchQuery(clubDirectoryQueryOptions(school));
  if (listing === "roles") void queryClient.prefetchQuery(positionDirectoryQueryOptions(school));
}

/**
 * How many listings the page behind `list` shows: the page's own filters over
 * the same snapshot the page reads, so the number is the one it opens with.
 * Null while that is read, and when it cannot be.
 */
export function useListTotal(list: SiteMessageList, school: string, today: string): number | null {
  const { getSchoolTimezone } = useSchoolDirectory();
  const pageClock = usePageClock();
  const nonClubs = useNonClubHosts(school);
  const chosenScope = useSearchStore((state) => state.hostScope);
  const previewEvents = usePreviewEvents(school);
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: list.in === "events" });
  const { data: directory } = useQuery({ ...clubDirectoryQueryOptions(school), enabled: list.in === "clubs" });
  const { data: open } = useQuery({ ...positionDirectoryQueryOptions(school), enabled: list.in === "roles" && !list.past });
  const { data: closed } = useQuery({ ...pastPositionsQueryOptions(school), enabled: list.in === "roles" && list.past });
  const positions = list.past ? closed : open?.items;

  return useMemo(() => {
    switch (list.in) {
      case "events": {
        if (!feed) return null;
        if (list.show === "featured") return buildEventHighlights(feed.items, pageClock(), nonClubs).featured.length;
        const filters = filterStateToStoreValues(eventListFilters(list, today, { ...EMPTY_FILTER_STATE, hostScope: chosenScope }));
        return filterEvents([...feed.items, ...previewEvents], {
          ...filters,
          hostScope: resolveHostScope(filters.hostScope, filters.sportsGame),
          nonClubs,
          goingEventIds: [],
          campusSeasonOptions: [],
        }, getSchoolTimezone).length;
      }
      case "clubs":
        return directory
          ? filterClubs(clubsInHostScope(directory.items, listHostScope(list, chosenScope), nonClubs), {
            search: list.words, categories: [], minEvents: 0, addedSince: list.show === "new" ? newlyAddedSince() : null,
          }).length
          : null;
      case "roles":
        return positions
          ? filterPositions(positions, { search: list.words, ...roleListFilters(list) }, getSchoolTimezone(school)).length
          : null;
    }
  }, [list, today, school, feed, previewEvents, directory, positions, nonClubs, chosenScope, getSchoolTimezone, pageClock]);
}
