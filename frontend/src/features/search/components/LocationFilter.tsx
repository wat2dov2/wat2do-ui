import { useId, useMemo, useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown, ChevronUp, Search } from "lucide-react";
import {
  chooseLocations,
  locationChoiceKey,
  matchesLocationSearch,
  type LocationOption,
} from "@/features/search/api/searchService";
import { Stack } from "@/shared/layout/stack";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

interface LocationControls {
  /** Every place the school's upcoming events are at. */
  options: readonly LocationOption[];
  /** The chosen places' values (none chosen is every place). */
  selected: readonly string[];
  onChange: (locations: string[]) => void;
}

interface LocationPickerProps extends LocationControls {
  /** Inside the filters sheet the list gets a frame of its own; in a popover the popover is the frame. */
  framed?: boolean;
}

/**
 * Type to find a place, tap places to pick any number of them. "All locations"
 * picks every place (each shows picked), and tapping it again clears every
 * place so the next tap picks just one; unpicking one keeps the others, and a
 * search that finds several places can pick them all. At a school with a
 * building table the places are its buildings, and locations no building
 * names wait under "Other places".
 */
export function LocationPicker({ options, selected, onChange, framed = false }: LocationPickerProps) {
  const { t } = useTranslation();
  const listId = useId();
  const [search, setSearch] = useState("");
  const [otherOpen, setOtherOpen] = useState(false);
  // None chosen filters nothing; `cleared` only changes how that looks: every place unpicked instead of every place picked.
  const [cleared, setCleared] = useState(false);
  const all = selected.length === 0 && !cleared;
  const chosenKeys = useMemo(() => new Set(selected.map(locationChoiceKey)), [selected]);
  const matches = useMemo(() => options.filter(option => matchesLocationSearch(option, search)), [options, search]);
  const searching = search.trim().length > 0;
  const picked = (option: LocationOption) => all || chosenKeys.has(option.key);
  const unpickedMatches = matches.filter(option => !picked(option));
  const others = matches.filter(option => option.other);
  const showOthers = otherOpen || searching;
  const choose = (values: string[], pick: boolean) => {
    const next = chooseLocations(selected, values, pick, options, cleared && selected.length === 0);
    // Unpicking the last chosen place leaves none picked, not every place.
    setCleared(!pick && next.length === 0);
    onChange(next);
  };
  const toggleAll = () => {
    setCleared(all);
    if (!all) onChange([]);
  };

  const row = (option: LocationOption) => (
    <Button
      activation="click"
      key={option.key}
      type="button"
      role="option"
      aria-selected={picked(option)}
      variant="ghost"
      size="navigation"
      selected={picked(option)}
      selectionIndicator="none"
      onClick={() => choose([option.value], !picked(option))}
    >
      <span className="min-w-0 truncate">{option.label}</span>
      <span className="ml-auto text-xs tabular-nums text-muted-foreground in-data-[selected=true]:text-current">{option.count}</span>
    </Button>
  );

  return (
    <Stack gap={0} className={cn("min-h-0", framed && "overflow-hidden rounded-xl border border-border")}>
      <Stack direction="horizontal" align="center" gap={2} className="border-b border-border px-3">
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-label={t("filters.searchLocations")}
          placeholder={t("filters.searchLocations")}
          value={search}
          onChange={event => setSearch(event.currentTarget.value)}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-none md:text-sm"
        />
      </Stack>
      <Stack gap={1} id={listId} role="listbox" aria-multiselectable="true" aria-label={t("filters.location")} className="max-h-64 overflow-y-auto overscroll-contain p-1">
        {searching ? (
          unpickedMatches.length > 1 ? (
            <Button activation="click" type="button" variant="ghost" size="navigation" onClick={() => choose(unpickedMatches.map(option => option.value), true)}>
              {t("filters.selectAllMatches", { count: unpickedMatches.length })}
            </Button>
          ) : null
        ) : (
          <Button activation="click" type="button" role="option" aria-selected={all} variant="ghost" size="navigation" selected={all} selectionIndicator="none" onClick={toggleAll}>
            {t("filters.allLocations")}
          </Button>
        )}
        {matches.filter(option => !option.other).map(row)}
        {others.length > 0 ? (
          <Button activation="click" type="button" variant="ghost" size="navigation" aria-expanded={showOthers} disabled={searching} onClick={() => setOtherOpen(open => !open)}>
            <span className="min-w-0 truncate">{t("filters.otherPlaces")}</span>
            <span className="ml-auto text-xs tabular-nums text-muted-foreground">{others.length}</span>
            {showOthers ? <ChevronUp aria-hidden="true" /> : <ChevronDown aria-hidden="true" />}
          </Button>
        ) : null}
        {showOthers ? others.map(row) : null}
        {matches.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            {options.length === 0 ? t("filters.noLocations") : t("filters.noLocationMatches")}
          </p>
        ) : null}
      </Stack>
    </Stack>
  );
}

/** The filter row's place chip: "All locations" until places are picked, then their name or number. */
export function LocationFilter(controls: LocationControls) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const { selected, options } = controls;
  const label = selected.length === 0 ? t("filters.allLocations")
    : selected.length === 1 ? options.find(option => option.key === locationChoiceKey(selected[0]!))?.label ?? selected[0]
    : t("filters.locationCount", { count: selected.length });

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger activation="click" asChild>
        <Button
          activation="click"
          size="sm"
          variant={selected.length > 0 ? "primary" : "outline"}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          <span className="max-w-40 truncate">{label}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent data-activation="click" variant="panel" align="start" aria-label={t("filters.location")}>
        <LocationPicker {...controls} />
      </PopoverContent>
    </Popover>
  );
}
