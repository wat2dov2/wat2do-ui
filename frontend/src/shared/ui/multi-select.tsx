import { Button } from "@/shared/ui/button";
import { useTranslatedOptions } from "@/shared/hooks/useTranslatedOptions";

interface MultiSelectProps {
  options: string[];
  selected: string[];
  onToggle: (value: string) => void;
  className?: string;
  translationKeyPrefix?: string;
  getLabel?: (value: string) => string;
  /** An option that cannot be picked yet. */
  isDisabled?: (value: string) => boolean;
}

export function MultiSelect({
  options,
  selected,
  onToggle,
  className = "",
  translationKeyPrefix,
  getLabel,
  isDisabled,
}: MultiSelectProps) {
  const translatedOptions = useTranslatedOptions(options, translationKeyPrefix);
  const labeledOptions = getLabel
    ? options.map((value) => ({ value, label: getLabel(value) }))
    : translatedOptions;

  return (
    <div className={className}>
      <div className="flex flex-wrap justify-start gap-2">
        {labeledOptions.map(({ value, label }) => {
          const isSelected = selected.includes(value);
          return (
            <Button
              activation="click"
              key={value}
              type="button"
              size="sm"
              disabled={isDisabled?.(value)}
              onClick={() => onToggle(value)}
              variant={isSelected ? "primary" : "outline"}
              aria-pressed={isSelected}
            >
              {label}
            </Button>
          );
        })}
      </div>
    </div>
  );
}
