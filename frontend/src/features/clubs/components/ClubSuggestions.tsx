import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { ClubTile } from "@/features/clubs/components/ClubTile";
import { clubsByUpcomingEvents, findableClubs } from "@/features/clubs/lib/clubSuggestions";
import { getClubSocialHandle } from "@/features/clubs/utils/clubCardContent";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { usePageClock } from "@/shared/hooks/usePageClock";
import type { Club } from "@/shared/types";
import { DatedLine } from "@/shared/ui/dated-line";
import { useSearchBox } from "@/shared/ui/search-box-context";
import { SearchSuggestions } from "@/shared/ui/search-suggestions";
import { translateCategory } from "@/shared/utils/event";

export interface ClubSuggestionsProps {
  school: string;
  /** The clubs the page lists before its search and filters, as the reader's host choice has it. */
  clubs: Club[];
  /** Opens the club as its card does. */
  onClubClick: (club: Club) => void;
}

/**
 * The clubs page's suggestions, from the directory the page already holds:
 * what matches the typed text, and before a letter the clubs with the most
 * events to come.
 */
export function ClubSuggestions({ school, clubs, onClubClick }: ClubSuggestionsProps) {
  const { t } = useTranslation();
  const pageClock = usePageClock();
  const { used } = useSearchBox();
  // Only the school's events say what is to come: a visit that already holds them, however old, asks for nothing.
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: used, staleTime: Infinity });
  const findable = useMemo(() => used ? findableClubs(clubs) : [], [used, clubs]);
  const busiest = useMemo(
    () => feed ? clubsByUpcomingEvents(findable.map(({ item }) => item), feed.items, pageClock()) : [],
    [feed, findable, pageClock],
  );

  return (
    <SearchSuggestions
      findable={findable}
      starters={{ heading: t("clubs.mostUpcomingEvents"), items: busiest }}
      onSelect={onClubClick}
      row={(club) => {
        const category = club.categories[0];
        return {
          image: <ClubTile club={club} />,
          title: club.club_name,
          // A club nobody has sorted into a category yet goes by its handle.
          line: <DatedLine text={category ? translateCategory(category, t) : getClubSocialHandle(club)} />,
        };
      }}
    />
  );
}
