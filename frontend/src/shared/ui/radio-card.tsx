import type { ReactNode } from "react";
import { cn } from "@/shared/lib/utils";
import { OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";

/** A choice as a card of its own: a radio (`RadioCard`), or a link that stands in the same row. */
export const CHOICE_CARD_STYLES = cn(
  OUTLINE_CONTROL_STYLES,
  "cursor-pointer rounded-xl text-start font-medium outline-none transition-colors focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50",
);

interface RadioCardProps<Value extends string> {
  name: string;
  value: Value;
  checked: boolean;
  onChoose: (value: Value) => void;
  className?: string;
  children: ReactNode;
}

/** One choice of a `radiogroup`. The whole card is pressed, and the chosen one stands out by its outline. */
export function RadioCard<Value extends string>({ name, value, checked, onChoose, className, children }: RadioCardProps<Value>) {
  return (
    <label
      className={cn(
        CHOICE_CARD_STYLES,
        // The page may scroll to a focused radio, so it stays inside its own card.
        "relative has-checked:border-foreground has-checked:bg-surface-hover has-checked:ring-1 has-checked:ring-foreground dark:has-checked:border-foreground dark:has-checked:bg-secondary-hover",
        "has-focus-visible:border-ring has-focus-visible:ring-[3px] has-focus-visible:ring-ring/50",
        className,
      )}
    >
      <input type="radio" name={name} value={value} checked={checked} onChange={() => onChoose(value)} className="sr-only" />
      {children}
    </label>
  );
}
