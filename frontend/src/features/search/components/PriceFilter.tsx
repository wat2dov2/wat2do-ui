import { useState } from "react";
import { useTranslation } from "react-i18next";
import { FormGrid } from "@/shared/layout/form-grid";
import { Stack } from "@/shared/layout/stack";
import { Button } from "@/shared/ui/button";
import { ChevronDown } from "lucide-react";
import { Input } from "@/shared/ui/input";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";
import { priceRangeLabel } from "@/shared/utils/filter";

interface PriceRangeControls {
  minPrice: string;
  maxPrice: string;
  setMinPrice: (value: string) => void;
  setMaxPrice: (value: string) => void;
}

/** Min and max side by side; the placeholders and the "Price" heading around them name the pair. */
export function PriceRangeFields({ minPrice, maxPrice, setMinPrice, setMaxPrice }: PriceRangeControls) {
  const { t } = useTranslation();
  return (
    <FormGrid columns={2} collapse={false}>
      <Input type="number" min="0" step="0.01" aria-label={t("filters.minimumPrice")} placeholder={t("filters.min")} value={minPrice} onChange={event => setMinPrice(event.currentTarget.value)} />
      <Input type="number" min="0" step="0.01" aria-label={t("filters.maxPrice")} placeholder={t("filters.max")} value={maxPrice} onChange={event => setMaxPrice(event.currentTarget.value)} />
    </FormGrid>
  );
}

/** Only the free events: the range from nothing to zero, in one tap. */
export function FreeOnlyButton({ minPrice, maxPrice, setMinPrice, setMaxPrice, onToggled }: PriceRangeControls & { onToggled?: () => void }) {
  const { t } = useTranslation();
  const freeOnly = minPrice === "" && maxPrice === "0";
  return (
    <Button activation="click" size="sm" variant="outline" selected={freeOnly} selectionIndicator="none" onClick={() => {
      setMinPrice("");
      setMaxPrice(freeOnly ? "" : "0");
      onToggled?.();
    }}>
      {t("common.free")}
    </Button>
  );
}

export function PriceFilter(controls: PriceRangeControls) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const label = priceRangeLabel(controls.minPrice, controls.maxPrice, t("common.free"));

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger activation="click" asChild>
        <Button activation="click" size="sm" variant="outline" selected={label !== null} selectionIndicator="none" aria-expanded={open}>
          {label ?? t("filters.anyPrice")}
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" aria-label={t("filters.price")}>
        <Stack gap={3}>
          <FreeOnlyButton {...controls} onToggled={() => setOpen(false)} />
          <PriceRangeFields {...controls} />
        </Stack>
      </PopoverContent>
    </Popover>
  );
}
