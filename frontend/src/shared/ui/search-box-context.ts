"use client";

import { createContext, useContext, type KeyboardEvent, type RefObject } from "react";
import type { SuggestionComboboxProps } from "@/shared/ui/suggestion-input";

/** How a search box works the list under it. */
export interface SearchListHandle {
  show: () => void;
  hide: () => void;
  /** The reader left the box: a list still waiting for what it shows must not open behind them. */
  leave: () => void;
  /** Prevents the key's default when it was for the list. */
  handleKeyDown: (event: KeyboardEvent<HTMLInputElement>) => void;
}

/** What a search box tells the list under it. */
export interface SearchBox {
  /** What is typed, searched for yet or not. */
  query: string;
  /** Whether the reader has been in the box: until then a list works nothing out and asks for nothing. */
  used: boolean;
  /** The whole box, which the list sits under. */
  boxRef: RefObject<HTMLDivElement | null>;
  /** The list hands its controls over here. */
  listRef: RefObject<SearchListHandle | null>;
  /** What the box's input tells screen readers about the list. */
  onComboboxChange: (props: SuggestionComboboxProps) => void;
}

/**
 * The search box (`SubmittedSearchInput`) its suggestions sit under.
 *
 * It lives apart from the list (`SearchSuggestions`) so that every search box
 * can offer one without loading it.
 */
export const SearchBoxContext = createContext<SearchBox | null>(null);

export function useSearchBox(): SearchBox {
  const box = useContext(SearchBoxContext);
  if (!box) throw new Error("Search suggestions belong in a search box's `suggestions`");
  return box;
}
