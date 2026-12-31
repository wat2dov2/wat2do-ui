import { Circle } from "lucide-react";
import { OUTLINE_CONTROL_STYLES } from "@/shared/ui/button";
import { cn } from "@/shared/lib/utils";

interface RadioOption<Value extends string> {
  value: Value;
  label: string;
  description?: string;
}

interface RadioOptionGroupProps<Value extends string> {
  options: RadioOption<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  name: string;
  /** What is being chosen, for a group with no label of its own on the page. */
  label?: string;
  className?: string;
}

export function RadioOptionGroup<Value extends string>({
  options,
  value,
  onChange,
  name,
  label,
  className = "",
}: RadioOptionGroupProps<Value>) {
  return (
    <div role={label ? "radiogroup" : undefined} aria-label={label} className={cn("space-y-2", className)}>
      {options.map((option) => (
        <label
          key={option.value}
          className={cn(
            OUTLINE_CONTROL_STYLES,
            "flex cursor-pointer items-center gap-2 rounded-xl p-3",
          )}
        >
          <div className="relative">
            <input
              type="radio"
              name={name}
              value={option.value}
              checked={value === option.value}
              onChange={() => onChange(option.value)}
              className="sr-only"
            />
            <Circle
              className={`w-4 h-4 ${
                value === option.value
                  ? "text-primary fill-primary"
                  : "text-muted-foreground"
              }`}
            />
          </div>
          <div className="flex-1">
            <div className="font-medium text-sm">{option.label}</div>
            {option.description && (
              <div className="text-xs text-muted-foreground">{option.description}</div>
            )}
          </div>
        </label>
      ))}
    </div>
  );
}
