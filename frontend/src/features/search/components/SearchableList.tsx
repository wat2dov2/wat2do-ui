import { useId, type ReactNode } from "react";
import { Search } from "lucide-react";
import { Stack } from "@/shared/layout/stack";
import { cn } from "@/shared/lib/utils";

interface SearchableListProps {
  search: string;
  onSearchChange: (search: string) => void;
  searchLabel: string;
  /** What the list holds, for screen readers. */
  label: string;
  /** Inside the filters sheet the list gets a frame of its own and one height, so typing never moves the sheet; in a popover the popover is the frame. */
  framed?: boolean;
  /** Its options, any number of which can be picked. */
  children: ReactNode;
}

/** A list to pick from with a search box over it: the filters' places and clubs. */
export function SearchableList({ search, onSearchChange, searchLabel, label, framed = false, children }: SearchableListProps) {
  const listId = useId();
  return (
    <Stack gap={0} className={cn("min-h-0", framed && "overflow-hidden rounded-xl border border-border")}>
      <Stack direction="horizontal" align="center" gap={2} className="border-b border-border px-3">
        <Search aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
        <input
          type="search"
          role="combobox"
          aria-expanded="true"
          aria-controls={listId}
          aria-label={searchLabel}
          placeholder={searchLabel}
          value={search}
          onChange={event => onSearchChange(event.currentTarget.value)}
          className="min-w-0 flex-1 bg-transparent py-2.5 text-base text-foreground placeholder:text-muted-foreground focus:outline-none md:text-sm"
        />
      </Stack>
      <Stack gap={1} id={listId} role="listbox" aria-multiselectable="true" aria-label={label} className={cn("overflow-y-auto overscroll-contain p-1", framed ? "h-64" : "max-h-64")}>
        {children}
      </Stack>
    </Stack>
  );
}
