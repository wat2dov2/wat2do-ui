import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Calendar } from "lucide-react";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { findableEvents } from "@/features/events/lib/eventSuggestions";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event, EventHostScope } from "@/shared/types";
import { DatedLine } from "@/shared/ui/dated-line";
import { useSearchBox } from "@/shared/ui/search-box-context";
import { SearchSuggestions } from "@/shared/ui/search-suggestions";
import { ImageTile } from "@/shared/ui/tile";
import { formatCardDate } from "@/shared/utils/date";

interface EventSuggestionsProps {
  school: string;
  hostScope: EventHostScope;
  nonClubs: NonClubHosts | null;
  /** Null before the browser's clock is known: nothing is suggested yet. */
  currentTimeMs: number | null;
  /** Opens the event as its card does; the drawer's arrows step through `row`. */
  onEventClick: (event: Event, row: readonly Event[]) => void;
}

/**
 * The events page's suggestions, from the feed the page already holds: what
 * matches the typed text, and the soonest featured events before a letter.
 */
export function EventSuggestions({ school, hostScope, nonClubs, currentTimeMs, onEventClick }: EventSuggestionsProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  const { used } = useSearchBox();
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: false });
  const findable = useMemo(
    () => used && feed && currentTimeMs !== null ? findableEvents(feed.items, currentTimeMs, hostScope, nonClubs) : [],
    [used, feed, currentTimeMs, hostScope, nonClubs],
  );
  const featured = useMemo(() => findable.map(({ item }) => item).filter((event) => event.featured === true), [findable]);

  return (
    <SearchSuggestions
      findable={findable}
      starters={{ heading: t("filters.featured"), items: featured }}
      onSelect={onEventClick}
      row={(event) => ({
        image: <ImageTile src={event.source_image_url ?? null} kind="poster" fallback={<Calendar className="size-4 text-muted-foreground" />} />,
        title: event.title,
        line: <DatedLine date={formatCardDate(event, getSchoolTimezone(event.school), i18n.language || "en-US", new Date(currentTimeMs ?? 0))} text={event.club} />,
      })}
    />
  );
}
