import { useId, useState } from "react";
import { Button } from "@/shared/ui/button";
import { ChevronDown } from "lucide-react";
import { Field, FieldLabel } from "@/shared/ui/field";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

interface IntegerFilterProps {
  value: number;
  active: boolean;
  disabled?: boolean;
  onChange: (value: string) => void;
  /** Names the count, such as "0 events"; the chip puts its ">" before the number. */
  label: string;
  inputLabel: string;
}

export function IntegerFilter({ value, active, disabled = false, onChange, label, inputLabel }: IntegerFilterProps) {
  const inputId = useId();
  const [open, setOpen] = useState(false);
  // The label writes the number in its own language's digits.
  const [before, count, after] = label.split(/(\p{Nd}+)/u);

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger activation="click" asChild disabled={disabled}>
        <Button activation="click" disabled={disabled} size="sm" variant={active ? "primary" : "outline"} aria-pressed={active} aria-expanded={open}>
          {/* The sign and its number stay in this order whichever way the words around them read. */}
          <span>{before}<span dir="ltr">{`>${count}`}</span>{after}</span>
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start">
        <Field>
          <FieldLabel htmlFor={inputId}>{inputLabel}</FieldLabel>
          <Input
            id={inputId}
            format="integer"
            defaultValue={value}
            onChange={(event) => onChange(event.currentTarget.value)}
          />
        </Field>
      </PopoverContent>
    </Popover>
  );
}
