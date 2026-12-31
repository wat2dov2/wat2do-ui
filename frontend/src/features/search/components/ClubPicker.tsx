import { useDeferredValue, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import type { ClubOption } from "@/features/search/api/searchService";
import { SearchableList } from "@/features/search/components/SearchableList";
import { Button } from "@/shared/ui/button";
import { textSearch } from "@/shared/utils/textSearch";

interface ClubPickerProps {
  /** Every club the school's upcoming events are by. */
  options: readonly ClubOption[];
  /** The chosen clubs' names (none chosen is every club). */
  selected: readonly string[];
  onChange: (clubs: string[]) => void;
}

/** Type to find a club, tap clubs to check any number of them; the checked ones stay on top. */
export function ClubPicker({ options, selected, onChange }: ClubPickerProps) {
  const { t } = useTranslation();
  const [search, setSearch] = useState("");
  // Matching waits for typing to settle, so a long list never slows the keystrokes.
  const typed = useDeferredValue(search);
  // In the order the sheet opened with, so a club never moves from under the finger that checks it.
  const [checkedFirst] = useState(() => new Set(selected));
  const matches = useMemo(() => {
    const matchesSearch = textSearch(typed);
    const found = options.filter(option => matchesSearch([option.value]));
    return [...found.filter(option => checkedFirst.has(option.value)), ...found.filter(option => !checkedFirst.has(option.value))];
  }, [options, typed, checkedFirst]);

  return (
    <SearchableList framed search={search} onSearchChange={setSearch} searchLabel={t("filters.searchClub")} label={t("filters.club")}>
      {matches.map(option => {
        const checked = selected.includes(option.value);
        return (
          <Button
            activation="click"
            key={option.key}
            type="button"
            role="option"
            aria-selected={checked}
            variant="ghost"
            size="navigation"
            selected={checked}
            onClick={() => onChange(checked ? selected.filter(club => club !== option.value) : [...selected, option.value])}
          >
            <span dir="auto" className="min-w-0 truncate">{option.value}</span>
            <span className="ms-auto text-xs tabular-nums text-muted-foreground in-data-[selected=true]:text-current">{option.count}</span>
          </Button>
        );
      })}
      {matches.length === 0 ? (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">{t("filters.noClubs")}</p>
      ) : null}
    </SearchableList>
  );
}
