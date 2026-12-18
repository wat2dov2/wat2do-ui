import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { campusPartnerQueryOptions, clubDirectoryQueryOptions } from "@/features/clubs/api/clubs.api";
import { eventsThisWeek, partnerPageClubs, type PartnerClubTab } from "@/features/clubs/lib/campusPartners";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { useEventStats } from "@/features/events/hooks/useEventStats";
import { useCurrentTime } from "@/features/events/hooks/useGoingEvents";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

/**
 * A campus partner's co-branded page: the partner, its school's clubs with
 * their claim status (the clubs directory's own snapshot), and the school's
 * events this week (the events feed's).
 */
export function useCampusPartnerPage(school: string, slug: string) {
  const partner = useQuery(campusPartnerQueryOptions(school, slug));
  const directory = useQuery(clubDirectoryQueryOptions(school));
  const feed = useQuery(eventFeedQueryOptions(school));
  const { data: eventStats, isSuccess: eventStatsReady } = useEventStats(school);
  const { getSchoolName, getSchoolTimezone } = useSchoolDirectory();
  const nowMs = useCurrentTime();
  const [tab, setTab] = useState<PartnerClubTab>("unclaimed");
  const [search, setSearch] = useState("");

  const allClubs = useMemo(() => directory.data?.items ?? [], [directory.data]);
  const claimedCount = useMemo(() => allClubs.filter((club) => club.verified).length, [allClubs]);
  const clubs = useMemo(() => partnerPageClubs(allClubs, tab, search), [allClubs, tab, search]);
  const weekEvents = useMemo(
    () => (feed.data && nowMs !== null ? eventsThisWeek(feed.data.items, getSchoolTimezone, nowMs) : null),
    [feed.data, getSchoolTimezone, nowMs],
  );

  return {
    partner: partner.data,
    partnerMissing: partner.isError,
    schoolName: getSchoolName(school),
    clubsLoading: directory.isPending,
    clubCount: directory.isPending ? null : allClubs.length,
    claimedCount: directory.isPending ? null : claimedCount,
    clubs,
    tab,
    setTab,
    search,
    setSearch,
    weekEvents,
    eventStats: eventStatsReady ? (eventStats ?? {}) : null,
  };
}
