import { useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useState, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { useRouter } from "next/navigation";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Calendar } from "lucide-react";
import { clubDirectoryQueryOptions } from "@/features/clubs/api/clubs.api";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { findableClubs, findableEvents, suggestFor } from "@/features/search/lib/searchSuggestions";
import { clubPagePath } from "@/shared/constants/routes";
import { SEARCH_INPUT_SELECTOR } from "@/shared/constants/ui";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event, EventHostScope } from "@/shared/types";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { PopoverAnchor } from "@/shared/ui/popover";
import { SuggestionPopover, useSuggestionList, type InputSuggestions, type SuggestionComboboxProps } from "@/shared/ui/suggestion-input";
import { ImageTile } from "@/shared/ui/tile";
import { formatCardDate } from "@/shared/utils/date";
import { nameInitial } from "@/shared/utils/string";

/** Whose events and clubs the search box suggests, and what opens an event. */
export interface SuggestionSource {
  school: string;
  hostScope: EventHostScope;
  nonClubs: NonClubHosts | null;
  /** Null before the browser's clock is known: nothing is suggested yet. */
  currentTimeMs: number | null;
  /** Opens the event as its card does; the drawer's arrows step through `row`. */
  onEventClick: (event: Event, row: readonly Event[]) => void;
}

/** How the search box works the list under it. */
export interface SearchSuggestionsHandle {
  show: () => void;
  hide: () => void;
  /** Prevents the key's default when it was for the list. */
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

interface SearchSuggestionsProps extends SuggestionSource {
  /** What is typed, searched for yet or not. */
  query: string;
  boxRef: RefObject<HTMLDivElement | null>;
  handleRef: RefObject<SearchSuggestionsHandle | null>;
  /** What the search box's input tells screen readers about the list. */
  onComboboxChange: (props: SuggestionComboboxProps) => void;
}

/**
 * The events and clubs matching what is typed in the events page's search box,
 * under it from the first letter; before one, the soonest featured events.
 * Events come from the feed the page already holds; the clubs load the first
 * time the box is used.
 */
export function SearchSuggestions({ school, hostScope, nonClubs, currentTimeMs, onEventClick, query, boxRef, handleRef, onComboboxChange }: SearchSuggestionsProps) {
  const { t, i18n } = useTranslation();
  const router = useRouter();
  const { getSchoolTimezone } = useSchoolDirectory();
  // The box may already hold the focus by the time this has loaded.
  const [focusedFirst] = useState(() => document.activeElement?.matches(SEARCH_INPUT_SELECTOR) ?? false);
  const [used, setUsed] = useState(focusedFirst);
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: false });
  const { data: directory } = useQuery({ ...clubDirectoryQueryOptions(school), enabled: used });

  const events = useMemo(
    () => used && feed && currentTimeMs !== null ? findableEvents(feed.items, currentTimeMs, hostScope, nonClubs) : [],
    [used, feed, currentTimeMs, hostScope, nonClubs],
  );
  const clubs = useMemo(
    () => directory ? findableClubs(directory.items, hostScope, nonClubs) : [],
    [directory, hostScope, nonClubs],
  );
  // Matching waits for typing to settle, so a big feed never slows the keystrokes.
  const typed = useDeferredValue(query);
  const found = useMemo(() => suggestFor(typed, events, clubs), [typed, events, clubs]);
  const featured = typed.trim() === "";

  const suggestions: InputSuggestions = {
    label: featured ? t("filters.featured") : t("search.suggestions"),
    onSelect: (key) => {
      // The box lets go of the focus, so closing the event later does not open the list again.
      boxRef.current?.querySelector("input")?.blur();
      const event = found.events.find((item) => `event-${item.id}` === key);
      const club = found.clubs.find((item) => `club-${item.id}` === key);
      if (event) onEventClick(event, found.events);
      else if (club) router.push(clubPagePath(club.id));
    },
    items: [
      ...found.events.map((event) => ({
        key: `event-${event.id}`,
        content: (
          <SuggestionRow
            tile={<ImageTile src={event.source_image_url ?? null} kind="poster" fallback={<Calendar className="size-4 text-muted-foreground" />} />}
            name={event.title}
            detail={formatCardDate(event, getSchoolTimezone(event.school), i18n.language || "en-US", new Date(currentTimeMs ?? 0))}
          />
        ),
      })),
      ...found.clubs.map((club) => ({
        key: `club-${club.id}`,
        content: (
          <SuggestionRow
            tile={(
              <ImageTile
                src={club.logo_url ?? null}
                kind="logo"
                fallback={<span className="text-sm font-medium text-muted-foreground">{nameInitial(club.club_name)}</span>}
              />
            )}
            name={club.club_name}
            detail={t("filters.club")}
          />
        ),
      })),
    ],
  };

  const list = useSuggestionList(suggestions, { kind: "search", startsOpen: focusedFirst });
  useImperativeHandle(handleRef, () => ({
    show: () => {
      setUsed(true);
      list.show();
    },
    hide: () => list.setOpen(false),
    handleKeyDown: list.handleKeyDown,
  }));
  const { comboboxProps, activeId } = list;
  useLayoutEffect(() => onComboboxChange(comboboxProps), [comboboxProps, onComboboxChange]);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <SuggestionPopover list={list} suggestions={suggestions} anchorRef={boxRef} heading={featured ? t("filters.featured") : undefined}>
      <PopoverAnchor virtualRef={boxRef} />
    </SuggestionPopover>
  );
}

function SuggestionRow({ tile, name, detail }: { tile: ReactNode; name: string; detail: string }) {
  return (
    <>
      {tile}
      <ItemContent>
        <ItemTitle><span className="line-clamp-1">{name}</span></ItemTitle>
        <ItemDescription>{detail}</ItemDescription>
      </ItemContent>
    </>
  );
}
