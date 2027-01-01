import { useState, useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SubmittedSearchInput } from "@/shared/ui/submitted-search-input";

interface SearchBarProps {
  searchQuery: string;
  onSearchChange: (query: string) => void;
  onSearchClear: () => void;
  /** The list under the box as the reader types (`SubmittedSearchInput`). */
  suggestions?: ReactNode;
}

export function SearchBar({
  searchQuery,
  onSearchChange,
  onSearchClear,
  suggestions,
}: SearchBarProps) {
  const { t } = useTranslation();
  const [localQuery, setLocalQuery] = useState(searchQuery);

  // Sync local state when external searchQuery prop changes
  useEffect(() => {
    setLocalQuery(searchQuery);
  }, [searchQuery]);

  const handleClear = () => {
    setLocalQuery("");
    onSearchClear();
  };

  return (
    <SubmittedSearchInput
      size="lg"
      value={localQuery}
      onChange={setLocalQuery}
      onSubmit={() => onSearchChange(localQuery.trim())}
      onClear={handleClear}
      placeholder={t("search.placeholder")}
      submitLabel={t("common.search")}
      clearLabel={t("search.clear")}
      suggestions={suggestions}
    />
  );
}
