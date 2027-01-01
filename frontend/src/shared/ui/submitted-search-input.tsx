import { Suspense, useMemo, useRef, useState, type ReactNode } from "react";
import { Search, X } from "lucide-react";
import { useEnterKeySubmit } from "@/shared/hooks";
import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress";
import { cn } from "@/shared/lib/utils";
import { useQuickUi } from "@/shared/store/quickUi.store";
import { OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";
import { SearchBoxContext, type SearchBox, type SearchListHandle } from "@/shared/ui/search-box-context";
import type { SuggestionComboboxProps } from "@/shared/ui/suggestion-input";
import { isSearchInputFocused } from "@/shared/utils/searchInput";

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
  /**
   * The list under the box as the reader types (a `SearchSuggestions`, which may
   * load on its own: until it has, the box works as it does without one). Enter
   * still searches for what is typed. Shown with Quick UI alone.
   */
  suggestions?: ReactNode;
  disabled?: boolean;
}

interface BoxButtonProps {
  label: string;
  disabled: boolean;
  onPress: () => void;
  className: string;
  children: ReactNode;
}

/** A button at the end of the box. Pressing it leaves the focus where it is. */
function BoxButton({ label, disabled, onPress, className, children }: BoxButtonProps) {
  return (
    <button
      type="button"
      disabled={disabled}
      {...createAdaptivePressHandlers({
        disabled,
        onClick: (event) => { event.preventDefault(); onPress(); },
      })}
      className={cn("absolute top-0 flex h-full items-center justify-center text-muted-foreground transition-colors hover:text-foreground", className)}
      aria-label={label}
    >
      {children}
    </button>
  );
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
  suggestions,
  disabled = false,
}: SubmittedSearchInputProps) {
  const quickUi = useQuickUi();
  const boxRef = useRef<HTMLDivElement>(null);
  const listRef = useRef<SearchListHandle>(null);
  // The reader may have been in the box before the page woke up.
  const [used, setUsed] = useState(isSearchInputFocused);
  const [combobox, setCombobox] = useState<SuggestionComboboxProps>();
  const box = useMemo((): SearchBox => ({ query: value, used, boxRef, listRef, onComboboxChange: setCombobox }), [value, used]);
  const list = quickUi ? suggestions : undefined;

  const showList = () => {
    setUsed(true);
    listRef.current?.show();
  };
  const submit = () => {
    listRef.current?.hide();
    onSubmit();
  };
  const handleEnterSubmit = useEnterKeySubmit<HTMLInputElement>({
    onSubmit: submit,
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
        {...(list ? combobox : undefined)}
        onChange={(event) => {
          onChange(event.target.value);
          showList();
        }}
        onFocus={showList}
        onBlur={() => listRef.current?.leave()}
        onKeyDown={(event) => {
          listRef.current?.handleKeyDown(event);
          if (!event.defaultPrevented) handleEnterSubmit(event);
        }}
        className={cn(
          "block h-full w-full min-w-0 rounded-none bg-transparent px-3 py-2 text-foreground outline-none placeholder:text-muted-foreground",
          size === "lg" ? "text-base leading-7" : "text-sm",
          value ? "pe-[5.5rem]" : "pe-14",
        )}
      />
      {value && (
        <BoxButton label={clearLabel} disabled={disabled} onPress={onClear} className="end-11 w-8">
          <X className="size-4" />
        </BoxButton>
      )}
      <BoxButton
        label={submitLabel}
        disabled={disabled}
        onPress={submit}
        className="end-0 w-11 rounded-s-none rounded-e-xl border-s border-border bg-transparent hover:bg-surface-hover dark:border-secondary dark:hover:bg-secondary-hover dark:hover:text-secondary-foreground"
      >
        <Search className="size-4" />
      </BoxButton>
      {list ? (
        <SearchBoxContext.Provider value={box}>
          <Suspense fallback={null}>{list}</Suspense>
        </SearchBoxContext.Provider>
      ) : null}
    </div>
  );
}
