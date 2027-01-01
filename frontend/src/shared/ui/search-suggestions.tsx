import { useDeferredValue, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useState, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { ItemContent, ItemDescription, ItemTitle } from "@/shared/ui/item";
import { PopoverAnchor } from "@/shared/ui/popover";
import { useSearchBox } from "@/shared/ui/search-box-context";
import { SuggestionPopover, useSuggestionList, type InputSuggestions } from "@/shared/ui/suggestion-input";
import { isSearchInputFocused } from "@/shared/utils/searchInput";
import { suggestFor, type Findable } from "@/shared/utils/searchSuggestions";

interface SearchSuggestionsProps<Item> {
  /** Everything that can be suggested, in the order equal matches keep. */
  findable: readonly Findable<Item>[];
  /** What shows before a letter is typed, best first, and the words over it. */
  starters: { heading: string; items: readonly Item[] };
  /** What an item's row shows; the line under its title is left out when it has none. */
  row: (item: Item) => { image: ReactNode; title: string; line: ReactNode };
  /** Opens an item as its card does; `shown` is every item listed with it. */
  onSelect: (item: Item, shown: readonly Item[]) => void;
}

/**
 * The list under a page's search box (`SubmittedSearchInput` `suggestions`):
 * what matches the typed text, from the first letter on, and a few `starters`
 * before one. Each page gives it its own items, out of what it already holds.
 */
export function SearchSuggestions<Item extends { id: number }>({ findable, starters, row, onSelect }: SearchSuggestionsProps<Item>) {
  const { t } = useTranslation();
  const { query, boxRef, listRef, onComboboxChange } = useSearchBox();
  // The box may already hold the focus by the time this has loaded.
  const [startsOpen] = useState(isSearchInputFocused);
  // Matching waits for typing to settle, so a big directory never slows the keystrokes.
  const typed = useDeferredValue(query);
  const shown = useMemo(() => suggestFor(typed, findable, starters.items), [typed, findable, starters.items]);
  const heading = typed.trim() === "" ? starters.heading : undefined;

  const suggestions: InputSuggestions = {
    label: heading ?? t("search.suggestions"),
    onSelect: (key) => {
      // The box lets go of the focus, so closing what opens does not open the list again.
      boxRef.current?.querySelector("input")?.blur();
      const item = shown.find(({ id }) => id === key);
      if (item) onSelect(item, shown);
    },
    items: shown.map((item) => {
      const { image, title, line } = row(item);
      return {
        key: item.id,
        content: (
          <>
            {image}
            <ItemContent>
              <ItemTitle><span dir="auto" className="line-clamp-1">{title}</span></ItemTitle>
              {/* One line that cuts itself: clamped as well, Safari draws "…" in place of its dot. */}
              {line ? <ItemDescription className="line-clamp-none">{line}</ItemDescription> : null}
            </ItemContent>
          </>
        ),
      };
    }),
  };

  const list = useSuggestionList(suggestions, { kind: "search", startsOpen });
  useImperativeHandle(listRef, () => ({
    show: list.show,
    hide: () => list.setOpen(false),
    leave: () => { if (!list.open) list.setOpen(false); },
    handleKeyDown: list.handleKeyDown,
  }));
  const { comboboxProps, activeId } = list;
  useLayoutEffect(() => onComboboxChange(comboboxProps), [comboboxProps, onComboboxChange]);
  useEffect(() => {
    if (activeId) document.getElementById(activeId)?.scrollIntoView({ block: "nearest" });
  }, [activeId]);

  return (
    <SuggestionPopover list={list} suggestions={suggestions} anchorRef={boxRef} heading={heading}>
      <PopoverAnchor virtualRef={boxRef} />
    </SuggestionPopover>
  );
}
