import { useId, useMemo, useRef, useState, type ComponentProps, type KeyboardEvent, type ReactNode, type RefObject } from "react";
import { createAdaptivePressHandlers, useMobileClickActivation } from "@/shared/hooks/useMouseDownPress";
import { cn } from "@/shared/lib/utils";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverAnchor, PopoverContent } from "@/shared/ui/popover";

export type InputSuggestionKey = string | number;

export interface InputSuggestion {
  key: InputSuggestionKey;
  content: ReactNode;
}

export interface InputSuggestions {
  /** Matches for what is typed, best first; the list hides while it is empty. */
  items: readonly InputSuggestion[];
  onSelect: (key: InputSuggestionKey) => void;
  /** Names the list for screen readers. */
  label: string;
}

/** What an input with a suggestion list tells screen readers about that list. */
export type SuggestionComboboxProps = Pick<
  ComponentProps<"input">,
  "role" | "autoComplete" | "aria-autocomplete" | "aria-expanded" | "aria-controls" | "aria-activedescendant"
>;

interface SuggestionListOptions {
  /**
   * `field` (a form's input): the best match is highlighted from the start, so
   * Enter picks it. `search` (a search box): nothing is until an arrow key
   * reaches a suggestion, so Enter still searches for what is typed.
   */
  kind: "field" | "search";
  startsOpen?: boolean;
}

/** The open state, highlight and keys of a suggestion list (an ARIA combobox), shared by every input that has one. */
export function useSuggestionList({ items, onSelect }: InputSuggestions, { kind, startsOpen = false }: SuggestionListOptions) {
  const firstIndex = kind === "field" ? 0 : -1;
  const [listOpen, setListOpen] = useState(startsOpen);
  const [activeIndex, setActiveIndex] = useState(firstIndex);
  const listId = useId();
  const open = listOpen && items.length > 0;
  const active = Math.min(activeIndex, items.length - 1);
  const activeId = open && active >= 0 ? `${listId}-${active}` : undefined;

  const show = () => {
    setListOpen(true);
    setActiveIndex(firstIndex);
  };

  const select = (key: InputSuggestionKey) => {
    setListOpen(false);
    onSelect(key);
  };

  /** Prevents the key's default when it was for the list. */
  const handleKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.nativeEvent.isComposing) return;
    if (event.key === "ArrowDown" || event.key === "ArrowUp") {
      event.preventDefault();
      if (!open) {
        show();
        return;
      }
      setActiveIndex(Math.max(firstIndex, Math.min(items.length - 1, active + (event.key === "ArrowDown" ? 1 : -1))));
    } else if (event.key === "Enter" && open && active >= 0) {
      // Picks the highlighted suggestion instead of submitting the form.
      event.preventDefault();
      select(items[active].key);
    }
  };

  const comboboxProps = useMemo((): SuggestionComboboxProps => ({
    autoComplete: "off",
    role: "combobox",
    "aria-autocomplete": "list",
    "aria-expanded": open,
    "aria-controls": listId,
    "aria-activedescendant": activeId,
  }), [open, listId, activeId]);

  return {
    kind,
    open,
    active,
    activeId,
    listId,
    show,
    setOpen: setListOpen,
    select,
    highlight: setActiveIndex,
    handleKeyDown,
    comboboxProps,
  };
}

interface SuggestionPopoverProps {
  list: ReturnType<typeof useSuggestionList>;
  suggestions: InputSuggestions;
  /** The input's box: pressing it keeps the list open. */
  anchorRef: RefObject<HTMLElement | null>;
  /** Says what the suggestions are when they are not matches for what is typed. */
  heading?: string;
  /** The popover's anchor (`PopoverAnchor`), with the input when it can sit inside. */
  children: ReactNode;
}

/** The dropdown of a `useSuggestionList`, under its input. Focus stays in the input. */
export function SuggestionPopover({ list, suggestions, anchorRef, heading, children }: SuggestionPopoverProps) {
  const mobileClickActivation = useMobileClickActivation();
  const isSearch = list.kind === "search";
  return (
    <Popover open={list.open} onOpenChange={list.setOpen}>
      {children}
      <PopoverContent
        align="start"
        className={cn("w-(--radix-popover-trigger-width) min-w-64 p-1", !isSearch && "bg-surface-elevated")}
        // Focus stays in the input, so typing goes on while the list is open.
        onOpenAutoFocus={(event) => event.preventDefault()}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => {
          if (anchorRef.current?.contains(event.target as Node)) event.preventDefault();
        }}
      >
        {heading ? <p aria-hidden="true" className="px-2 pt-1.5 pb-1 text-xs font-medium text-muted-foreground">{heading}</p> : null}
        <div
          id={list.listId}
          role="listbox"
          aria-label={suggestions.label}
          className={cn(
            // A search box's suggestions all show, as far as the screen has room (less the popover's padding and heading).
            isSearch ? "max-h-[min(24rem,calc(var(--radix-popover-content-available-height)-3rem))]" : "max-h-[280px]",
            "overflow-y-auto",
          )}
        >
          {suggestions.items.map((item, index) => (
            <div
              key={item.key}
              id={`${list.listId}-${index}`}
              role="option"
              aria-selected={index === list.active}
              data-active={index === list.active}
              {...createAdaptivePressHandlers({
                preferClick: mobileClickActivation,
                onMouseDown: (event) => {
                  // Keeps focus in the input.
                  event.preventDefault();
                  list.select(item.key);
                },
              })}
              // Under a search box the pointer only hovers: Enter goes on searching wherever it rests.
              onPointerMove={isSearch ? undefined : () => list.highlight(index)}
              className={cn(
                "flex cursor-pointer items-center gap-3 rounded-xl px-2 py-1.5 text-start text-sm text-foreground data-[active=true]:bg-surface-hover",
                isSearch && "hover:bg-surface-hover",
              )}
            >
              {item.content}
            </div>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}

type SuggestionInputProps = Omit<ComponentProps<typeof Input>, "role" | "autoComplete"> & {
  suggestions: InputSuggestions;
};

/**
 * A text input with a dropdown of suggestions under it (an ARIA combobox):
 * typing opens it, arrows move through it, Enter or a click picks one and
 * Escape closes it. Anything else typed stays as typed.
 */
export function SuggestionInput({ suggestions, onChange, onKeyDown, ...props }: SuggestionInputProps) {
  const anchorRef = useRef<HTMLDivElement>(null);
  const list = useSuggestionList(suggestions, { kind: "field" });

  return (
    <SuggestionPopover list={list} suggestions={suggestions} anchorRef={anchorRef}>
      <PopoverAnchor asChild>
        <div ref={anchorRef}>
          <Input
            {...props}
            {...list.comboboxProps}
            onChange={(event) => {
              list.show();
              onChange?.(event);
            }}
            onKeyDown={(event) => {
              onKeyDown?.(event);
              if (!event.defaultPrevented) list.handleKeyDown(event);
            }}
          />
        </div>
      </PopoverAnchor>
    </SuggestionPopover>
  );
}
