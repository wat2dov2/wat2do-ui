import { useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useState, type KeyboardEvent, type RefObject } from "react";
import { useQuery } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { Calendar } from "lucide-react";
import type { NonClubHosts } from "@/features/clubs/lib/nonClubHosts";
import { eventFeedQueryOptions } from "@/features/events/api/events.api";
import { findableEvents, suggestFor } from "@/features/search/lib/searchSuggestions";
import { SEARCH_INPUT_SELECTOR } from "@/shared/constants/ui";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import type { Event, EventHostScope } from "@/shared/types";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { PopoverAnchor } from "@/shared/ui/popover";
import { SuggestionPopover, useSuggestionList, type InputSuggestions, type SuggestionComboboxProps } from "@/shared/ui/suggestion-input";
import { ImageTile } from "@/shared/ui/tile";
import { formatCardDate } from "@/shared/utils/date";

/** Whose events the search box suggests, and what opens one. */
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
 * The events matching what is typed in the events page's search box, under it
 * from the first letter; before one, the soonest featured events. They come
 * from the feed the page already holds.
 */
export function SearchSuggestions({ school, hostScope, nonClubs, currentTimeMs, onEventClick, query, boxRef, handleRef, onComboboxChange }: SearchSuggestionsProps) {
  const { t, i18n } = useTranslation();
  const { getSchoolTimezone } = useSchoolDirectory();
  // The box may already hold the focus by the time this has loaded.
  const [focusedFirst] = useState(() => document.activeElement?.matches(SEARCH_INPUT_SELECTOR) ?? false);
  const [used, setUsed] = useState(focusedFirst);
  const { data: feed } = useQuery({ ...eventFeedQueryOptions(school), enabled: false });

  const events = useMemo(
    () => used && feed && currentTimeMs !== null ? findableEvents(feed.items, currentTimeMs, hostScope, nonClubs) : [],
    [used, feed, currentTimeMs, hostScope, nonClubs],
  );
  // Matching waits for typing to settle, so a big feed never slows the keystrokes.
  const typed = useDeferredValue(query);
  const found = useMemo(() => suggestFor(typed, events), [typed, events]);
  const featured = typed.trim() === "";

  const suggestions: InputSuggestions = {
    label: featured ? t("filters.featured") : t("search.suggestions"),
    onSelect: (key) => {
      // The box lets go of the focus, so closing the event later does not open the list again.
      boxRef.current?.querySelector("input")?.blur();
      const event = found.find((item) => item.id === key);
      if (event) onEventClick(event, found);
    },
    items: found.map((event) => ({
      key: event.id,
      content: (
        <>
          <ImageTile src={event.source_image_url ?? null} kind="poster" fallback={<Calendar className="size-4 text-muted-foreground" />} />
          <ItemContent>
            <ItemTitle><span className="line-clamp-1">{event.title}</span></ItemTitle>
            <ItemDescription>
              <span className="line-clamp-1">
                {[formatCardDate(event, getSchoolTimezone(event.school), i18n.language || "en-US", new Date(currentTimeMs ?? 0)), event.club].filter(Boolean).join(" · ")}
              </span>
            </ItemDescription>
          </ItemContent>
        </>
      ),
    })),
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
