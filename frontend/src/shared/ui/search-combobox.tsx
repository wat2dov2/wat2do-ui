import {
  Fragment,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
  type CSSProperties,
  type KeyboardEvent,
  type ReactNode,
} from "react";
import { Check, Search } from "lucide-react";
import { OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";
import { useEnterKeySubmit } from "@/shared/hooks";
import { createAdaptivePressHandlers, useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
} from "@/shared/ui/popover";

export type SearchComboboxVariant = "nav" | "field";
type SearchComboboxKey = string | number;

export interface SearchComboboxProps<T> {
  /** Key of the currently selected item, compared against getKey for the check mark. */
  selectedKey: SearchComboboxKey;
  onSelect: (item: T) => void;
  /** Complete in-memory option list. */
  items: readonly T[];
  getKey: (item: T) => SearchComboboxKey;
  getLabel: (item: T) => string;
  /** Additional client-side search terms beyond the item label and key. */
  getSearchTerms?: (item: T) => readonly string[];
  /** Heading over a run of results that share it. Items come in the order of their groups. */
  getGroupLabel?: (item: T) => string | undefined;
  /** Shown before a group's heading, such as a flag, from any item of the group. */
  renderGroupIcon?: (item: T) => ReactNode;
  /** Text shown on the trigger button (selected label or placeholder). */
  displayValue: string;
  /** Optional catch-all choice pinned before filtered results when it matches the query. */
  allOption?: T;
  /** Style the trigger text as a placeholder. */
  isPlaceholder?: boolean;
  /** Wrap the trigger label (e.g. with a highlighter). Defaults to a plain truncating span. */
  renderTriggerLabel?: (label: string) => ReactNode;
  /** Shown before the trigger label, such as the selected item's icon. */
  triggerIcon?: ReactNode;
  /** Shown before each result's label, such as the item's icon. */
  renderItemIcon?: (item: T) => ReactNode;
  /** Mark the selected result with a check before it. Off, only the row's highlight marks it. */
  showSelectedCheck?: boolean;
  variant?: SearchComboboxVariant;
  align?: "start" | "center" | "end";
  id?: string;
  searchPlaceholder: string;
  emptyLabel: string;
  contentClassName?: string;
  triggerClassName?: string;
}

const VARIANT_TRIGGER_STYLES: Record<SearchComboboxVariant, string> = {
  nav: "flex h-8 min-w-0 items-center gap-1.5 overflow-hidden rounded-xl bg-transparent px-3 text-sm text-foreground transition-colors hover:bg-surface-hover",
  field: cn(
    OUTLINE_CONTROL_STYLES,
    "flex h-9 w-full min-w-0 items-center justify-between gap-2 rounded-xl px-3 py-2 text-start text-base transition-[color,box-shadow] outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 disabled:bg-muted disabled:cursor-not-allowed disabled:opacity-50 md:text-sm",
  ),
};

const VARIANT_CONTENT_STYLES: Record<SearchComboboxVariant, string> = {
  nav: "w-[280px]",
  field: "w-[var(--search-combobox-trigger-width)] min-w-[280px]",
};

/**
 * Generic client-side search-and-select combobox: a popover with a search
 * input and a scrollable result list. The single source of truth for static
 * school and club pickers.
 */
export function SearchCombobox<T>({
  selectedKey,
  onSelect,
  items,
  getKey,
  getLabel,
  getSearchTerms,
  getGroupLabel,
  renderGroupIcon,
  displayValue,
  allOption,
  isPlaceholder = false,
  renderTriggerLabel,
  triggerIcon,
  renderItemIcon,
  showSelectedCheck = true,
  variant = "field",
  align = "start",
  id,
  searchPlaceholder,
  emptyLabel,
  contentClassName,
  triggerClassName,
}: SearchComboboxProps<T>) {
  const [open, setOpen] = useState(false);
  const mobileClickActivation = useMobileClickActivation();
  const [filterClickActivation, setFilterClickActivation] = useState(false);
  const [search, setSearch] = useState("");
  const [activeIndex, setActiveIndex] = useState(0);
  const listId = useId();
  const resultsRef = useRef<HTMLDivElement>(null);
  const [triggerWidth, setTriggerWidth] = useState(280);
  const triggerRef = useRef<HTMLButtonElement>(null);

  const displayedResults = useMemo(() => {
    const normalizedQuery = search.trim().toLocaleLowerCase();
    const matchesQuery = (item: T) => {
      if (!normalizedQuery) return true;

      const terms = getSearchTerms?.(item) ?? [
        getLabel(item),
        String(getKey(item)),
      ];
      return terms.some((term) =>
        term.toLocaleLowerCase().includes(normalizedQuery),
      );
    };
    const matchingItems = items.filter(matchesQuery);

    if (allOption === undefined || !matchesQuery(allOption)) {
      return matchingItems;
    }

    const allKey = getKey(allOption);
    return [
      allOption,
      ...matchingItems.filter((item) => getKey(item) !== allKey),
    ];
  }, [allOption, getKey, getLabel, getSearchTerms, items, search]);

  const groups = useMemo(() => {
    const runs: { label: string | undefined; results: { item: T; index: number }[] }[] = [];
    displayedResults.forEach((item, index) => {
      const label = getGroupLabel?.(item);
      const lastRun = runs.at(-1);
      if (lastRun && lastRun.label === label) lastRun.results.push({ item, index });
      else runs.push({ label, results: [{ item, index }] });
    });
    return runs;
  }, [displayedResults, getGroupLabel]);

  const handleOpenChange = useCallback((nextOpen: boolean) => {
    setOpen(nextOpen);
    if (!nextOpen) {
      setSearch("");
      setActiveIndex(0);
    }
  }, []);

  const handleSelect = useCallback((item: T) => {
    onSelect(item);
    handleOpenChange(false);
  }, [handleOpenChange, onSelect]);

  const handleSelectActiveResult = useCallback(() => {
    const firstResult = displayedResults[Math.min(activeIndex, displayedResults.length - 1)];
    if (firstResult !== undefined) {
      handleSelect(firstResult);
    }
  }, [activeIndex, displayedResults, handleSelect]);

  const handleSearchEnter = useEnterKeySubmit<HTMLInputElement>({
    onSubmit: handleSelectActiveResult,
  });

  useEffect(() => {
    resultsRef.current?.querySelector(`[data-active="true"]`)?.scrollIntoView({ block: "nearest" });
  }, [activeIndex, open]);

  const handleSearchKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      setActiveIndex((index) => Math.max(0, Math.min(displayedResults.length - 1, index + (event.key === "ArrowDown" ? 1 : -1))));
    } else {
      handleSearchEnter(event);
    }
  };

  const triggerPressHandlers = createAdaptivePressHandlers({
    preferClick: mobileClickActivation,
    onClick: (event) => {
      event.stopPropagation();
      setTriggerWidth(event.currentTarget.getBoundingClientRect().width);
      setFilterClickActivation(Boolean(event.currentTarget.closest('[data-activation="click"]')));
      handleOpenChange(true);
      event.preventDefault();
    },
  });

  const handleTriggerKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (!["ArrowDown", "ArrowUp", "Enter", " "].includes(e.key)) return;

    e.preventDefault();
    setFilterClickActivation(Boolean(e.currentTarget.closest('[data-activation="click"]')));
    setTriggerWidth(e.currentTarget.getBoundingClientRect().width);
    if (!open) {
      handleOpenChange(true);
    }
  };

  const showEmpty = displayedResults.length === 0;

  const renderResult = ({ item, index }: { item: T; index: number }) => {
    const key = getKey(item);
    const selected = key === selectedKey;
    return (
      <button
        key={key}
        id={`${listId}-${index}`}
        role="option"
        aria-selected={selected}
        data-active={index === activeIndex}
        tabIndex={-1}
        type="button"
        {...createAdaptivePressHandlers({
          preferClick: mobileClickActivation || filterClickActivation,
          onClick: () => handleSelect(item),
        })}
        onPointerMove={() => setActiveIndex(index)}
        className={cn(
          "w-full flex items-center gap-2 px-2 py-2 text-sm rounded-xl text-start transition-colors",
          // Room for the group's heading, which stays over the results scrolling under it.
          getGroupLabel && "scroll-mt-7",
          selected
            ? "bg-primary text-primary-foreground"
            : "text-foreground hover:bg-surface-hover data-[active=true]:bg-surface-hover",
        )}
      >
        {showSelectedCheck ? (
          <Check
            className={cn(
              "w-4 h-4 shrink-0",
              selected ? "opacity-100" : "opacity-0",
            )}
          />
        ) : null}
        {renderItemIcon?.(item)}
        <span dir="auto" className="truncate">{getLabel(item)}</span>
      </button>
    );
  };

  const triggerClasses = cn(VARIANT_TRIGGER_STYLES[variant], triggerClassName);
  const contentStyles = cn(
    "p-0 bg-surface-elevated border-border",
    VARIANT_CONTENT_STYLES[variant],
    contentClassName,
  );
  const contentStyle = {
    "--search-combobox-trigger-width": `${triggerWidth}px`,
  } as CSSProperties;

  const labelNode = renderTriggerLabel ? (
    renderTriggerLabel(displayValue)
  ) : (
    <span
      dir="auto"
      className={cn(
        "min-w-0 flex-1 truncate",
        isPlaceholder && "text-muted-foreground",
      )}
    >
      {displayValue}
    </span>
  );

  return (
    <Popover open={open} onOpenChange={handleOpenChange}>
      <PopoverAnchor asChild>
        <button
          ref={triggerRef}
          id={id}
          type="button"
          data-elevation={variant === "field" ? "control" : undefined}
          className={triggerClasses}
          aria-expanded={open}
          aria-haspopup="listbox"
          {...triggerPressHandlers}
          onKeyDown={handleTriggerKeyDown}
        >
          {triggerIcon}
          {labelNode}
        </button>
      </PopoverAnchor>
      <PopoverContent
        data-activation={filterClickActivation ? "click" : undefined}
        className={contentStyles}
        align={align}
        style={contentStyle}
        onPointerDownOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) {
            event.preventDefault();
          }
        }}
        onInteractOutside={(event) => {
          if (triggerRef.current?.contains(event.target as Node)) {
            event.preventDefault();
          }
        }}
      >
        <div className="flex items-center border-b border-border px-3">
          <Search className="size-4 text-muted-foreground shrink-0" />
          <input
            type="text"
            role="combobox"
            aria-expanded={open}
            aria-controls={listId}
            aria-autocomplete="list"
            aria-activedescendant={displayedResults.length ? `${listId}-${Math.min(activeIndex, displayedResults.length - 1)}` : undefined}
            placeholder={searchPlaceholder}
            value={search}
            onChange={(e) => { setSearch(e.target.value); setActiveIndex(0); }}
            onKeyDown={handleSearchKeyDown}
            className="flex-1 px-2 py-2.5 text-sm bg-transparent focus:outline-none text-foreground placeholder:text-muted-foreground"
          />
        </div>

        <div ref={resultsRef} id={listId} role="listbox" aria-label={searchPlaceholder} className="max-h-[220px] overflow-y-auto p-1 empty:hidden">
          {showEmpty ? (
            <div className="py-6 text-center text-sm text-muted-foreground">
              {emptyLabel}
            </div>
          ) : (
            groups.map(({ label, results }, groupIndex) =>
              label ? (
                <div key={label} role="group" aria-labelledby={`${listId}-group-${groupIndex}`}>
                  <p
                    id={`${listId}-group-${groupIndex}`}
                    className="sticky -top-1 z-10 flex items-center gap-2 bg-surface-elevated px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground"
                  >
                    {renderGroupIcon?.(results[0]!.item)}
                    {label}
                  </p>
                  {results.map(renderResult)}
                </div>
              ) : (
                <Fragment key={groupIndex}>{results.map(renderResult)}</Fragment>
              ),
            )
          )}
        </div>
      </PopoverContent>
    </Popover>
  );
}
