import React from "react";
import { useTranslation } from "react-i18next";
import { X } from "lucide-react";
import { Stack } from "@/shared/layout/stack";
import { Button } from "@/shared/ui/button";

interface FilterSectionProps {
  title: string;
  children: React.ReactNode;
  indicator?: string;
  onClear?: () => void;
}

/**
 * One titled group in the filters sheet. Sections are separated by space alone
 * (no rules), and the title row keeps the clear chip's height so a section
 * does not grow when it becomes active.
 */
export const FilterSection = React.memo(function FilterSection({
  title,
  children,
  indicator,
  onClear,
}: FilterSectionProps) {
  const { t } = useTranslation();
  return (
    <Stack as="section" gap={2} data-activation="click">
      <Stack direction="horizontal" align="center" gap={2} className="min-h-8">
        <h3 className="text-sm font-semibold text-foreground">{title}</h3>
        {indicator && (
          <Button
            activation="click"
            variant="primary"
            size="sm"
            onClick={(e) => {
              e.stopPropagation();
              onClear?.();
            }}
            aria-label={t("filters.clearSection", { section: title })}
          >
            <X className="size-2" strokeWidth={3} />
            {indicator}
          </Button>
        )}
      </Stack>
      {children}
    </Stack>
  );
});
