import { lazy, Suspense, useState, useEffect, useRef } from "react";
import { useTranslation } from "react-i18next";
import type { SearchSuggestionsHandle, SuggestionSource } from "@/features/search/components/SearchSuggestions";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";
import type { SuggestionComboboxProps } from "@/shared/ui/suggestion-input";

const SearchSuggestions = lazy(() =>
  import("@/features/search/components/SearchSuggestions").then((module) => ({ default: module.SearchSuggestions })),
);

interface SearchBarProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSearchClear: () => void;
  /** Given, matching events and clubs show under the box as the reader types; Enter still searches. */
  suggestions?: SuggestionSource;
}

export function SearchBar({
  searchQuery,
  onSearchChange,
  onSearchClear,
  suggestions,
}: SearchBarProps) {
  const { t } = useTranslation();
  const [localQuery, setLocalQuery] = useState(searchQuery);
  const boxRef = useRef<HTMLDivElement>(null);
  // The list loads on its own; until it has, the box works as it does without one.
  const suggestionsRef = useRef<SearchSuggestionsHandle>(null);
  const [combobox, setCombobox] = useState<SuggestionComboboxProps>();

  // Sync local state when external searchQuery prop changes
  useEffect(() => {
    setLocalQuery(searchQuery);
  }, [searchQuery]);

  const handleClear = () => {
    setLocalQuery("");
    onSearchClear();
  };

  const handleSubmit = () => {
    suggestionsRef.current?.hide();
    onSearchChange(localQuery.trim());
  };

  return (
    <>
      <SubmittedSearchInput
        size="lg"
        value={localQuery}
        onChange={(value) => {
          setLocalQuery(value);
          suggestionsRef.current?.show();
        }}
        onSubmit={handleSubmit}
        onClear={handleClear}
        placeholder={t("search.placeholder")}
        submitLabel={t("common.search")}
        clearLabel={t("search.clear")}
        boxRef={boxRef}
        combobox={suggestions ? combobox : undefined}
        onFocus={() => suggestionsRef.current?.show()}
        onKeyDown={(event) => suggestionsRef.current?.handleKeyDown(event)}
      />
      {suggestions ? (
        <Suspense fallback={null}>
          <SearchSuggestions
            {...suggestions}
            query={localQuery}
            boxRef={boxRef}
            handleRef={suggestionsRef}
            onComboboxChange={setCombobox}
          />
        </Suspense>
      ) : null}
    </>
  );
}
