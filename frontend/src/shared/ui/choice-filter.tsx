import { useState } from "react";
import { ChevronDown, X } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { Separator } from "@/shared/ui/separator";

interface ChoiceFilterProps<Value extends string | number> {
  /** What the chip says: the choice made, or the filter's name while there is none. */
  label: string;
  /** Names the list of choices. */
  listLabel: string;
  options: readonly { value: Value; label: string }[];
  /** Null while nothing is chosen. */
  value: Value | null;
  /** Whether the choice narrows the page, which fills the chip. */
  active: boolean;
  onChange: (value: Value) => void;
  /** For a filter none of whose choices turns it off: the list's last row does, while it is on. */
  clear?: { label: string; onClear: () => void };
}

/** A filter row's chip for one choice out of a few, which it lists under itself. */
export function ChoiceFilter<Value extends string | number>({ label, listLabel, options, value, active, onChange, clear }: ChoiceFilterProps<Value>) {
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger activation="click" asChild>
        <Button
          activation="click"
          type="button"
          size="sm"
          variant={active ? "primary" : "outline"}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          {label}
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent data-activation="click" variant="menu" align="start">
        <div role="listbox" aria-label={listLabel}>
          {options.map((option) => (
            <Button
              activation="click"
              key={option.value}
              type="button"
              role="option"
              size="sm"
              variant={option.value === value ? "primary" : "ghost"}
              aria-selected={option.value === value}
              className="w-full justify-start"
              onClick={() => {
                onChange(option.value);
                setOpen(false);
              }}
            >
              {option.label}
            </Button>
          ))}
        </div>
        {clear && active ? (
          <>
            <Separator className="my-1" />
            <Button
              activation="click"
              type="button"
              size="sm"
              variant="ghost"
              className="w-full justify-start"
              onClick={() => {
                clear.onClear();
                setOpen(false);
              }}
            >
              <X aria-hidden="true" />
              {clear.label}
            </Button>
          </>
        ) : null}
      </PopoverContent>
    </Popover>
  );
}
