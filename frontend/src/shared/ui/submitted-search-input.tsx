import { Search, X } from "lucide-react";
import { useEnterKeySubmit } from "@/shared/hooks";
import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress";
import { cn } from "@/shared/lib/utils";
import { OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";
import type { SuggestionComboboxProps } from "@/shared/ui/suggestion-input";
import type { FocusEventHandler, KeyboardEvent, Ref } from "react";

interface SubmittedSearchInputProps {
  value: string;
  onChange: (value: string) => void;
  onSubmit: () => void;
  onClear: () => void;
  placeholder: string;
  submitLabel: string;
  clearLabel: string;
  size?: "default" | "lg";
  className?: string;
  /** Runs before Enter submits: preventing its default keeps the key from submitting. */
  onKeyDown?: (event: KeyboardEvent<HTMLInputElement>) => void;
  onFocus?: FocusEventHandler<HTMLInputElement>;
  /** The whole box, which a suggestion list sits under. */
  boxRef?: Ref<HTMLDivElement>;
  /** Given while the box has a suggestion list. */
  combobox?: SuggestionComboboxProps;
  disabled?: boolean;
}

export function SubmittedSearchInput({
  value,
  onChange,
  onSubmit,
  onClear,
  placeholder,
  submitLabel,
  clearLabel,
  size = "lg",
  className,
  onKeyDown,
  onFocus,
  boxRef,
  combobox,
  disabled = false,
}: SubmittedSearchInputProps) {
  const handleEnterSubmit = useEnterKeySubmit<HTMLInputElement>({
    onSubmit,
  });

  return (
    <div
      ref={boxRef}
      className={cn(
        OUTLINE_CONTROL_STYLES,
        "relative min-w-0 flex-1 overflow-hidden rounded-xl transition-[color,box-shadow] focus-within:border-ring focus-within:ring-[3px] focus-within:ring-ring/50",
        size === "lg" ? "h-11" : "h-9",
        className,
      )}
      data-elevation="control"
      data-size={size}
      data-skeleton-key="search"
    >
      <input
        type="text"
        disabled={disabled}
        data-search-input=""
        placeholder={placeholder}
        value={value}
        {...combobox}
        onChange={(event) => onChange(event.target.value)}
        onFocus={onFocus}
        onKeyDown={(event) => {
          onKeyDown?.(event);
          if (!event.defaultPrevented) handleEnterSubmit(event);
        }}
        className={cn(
          "block h-full w-full min-w-0 rounded-none bg-transparent px-3 py-2 text-foreground outline-none placeholder:text-muted-foreground",
          size === "lg" ? "text-base leading-7" : "text-sm",
          value ? "pr-[5.5rem]" : "pr-14",
        )}
      />
      {value && (
        <button
          type="button"
          disabled={disabled}
          {...createAdaptivePressHandlers({
            disabled,
            onClick: (event) => { event.preventDefault(); onClear(); },
          })}
          className="absolute right-11 top-0 flex h-full w-8 items-center justify-center text-muted-foreground transition-colors hover:text-foreground"
          aria-label={clearLabel}
        >
          <X className="size-4" />
        </button>
      )}
      <button
        type="button"
        disabled={disabled}
        {...createAdaptivePressHandlers({
          disabled,
          onClick: (event) => { event.preventDefault(); onSubmit(); },
        })}
        className="absolute right-0 top-0 flex h-full w-11 items-center justify-center rounded-l-none rounded-r-xl border-l border-border bg-transparent text-muted-foreground transition-colors hover:bg-surface-hover hover:text-foreground dark:border-secondary dark:hover:bg-secondary-hover dark:hover:text-secondary-foreground"
        aria-label={submitLabel}
      >
        <Search className="size-4" />
      </button>
    </div>
  );
}
