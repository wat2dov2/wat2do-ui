import type { ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal } from "lucide-react";
import { DrawerBody } from "@/shared/layout/drawer-body";
import { FormSection } from "@/shared/layout/form-section";
import { Button } from "@/shared/ui/button";
import {
  Drawer,
  DrawerContent,
  DrawerDescription,
  DrawerHeader,
  DrawerTitle,
} from "@/shared/ui/drawer";

interface MoreFiltersButtonProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  filterCount: number;
  children: ReactNode;
}

/** Opens the filters sheet. How many filters are on takes the icon's place, so the button never changes its width; a phone shows only that. */
export function MoreFiltersButton({ open, onOpenChange, filterCount, children }: MoreFiltersButtonProps) {
  const { t } = useTranslation();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      <Button
        activation="click"
        variant={open || filterCount > 0 ? "primary" : "outline"}
        size="sm"
        onClick={() => onOpenChange(!open)}
        aria-expanded={open}
        aria-label={t("common.moreFilters")}
        className="hit-area"
      >
        <span aria-hidden="true" className="flex size-5 items-center justify-center text-xs tabular-nums">
          {filterCount > 0 ? filterCount : <SlidersHorizontal />}
        </span>
        {/* Its words get bolder with a filter on: a hidden bold copy always holds their room. */}
        <span
          data-label={t("common.moreFilters")}
          className="grid justify-items-center after:invisible after:h-0 after:overflow-hidden after:font-medium after:content-[attr(data-label)] max-sm:hidden"
        >
          {t("common.moreFilters")}
        </span>
      </Button>
      <DrawerContent className="max-w-sm!">
        <DrawerHeader className="sr-only">
          <DrawerTitle>{t("common.moreFilters")}</DrawerTitle>
          <DrawerDescription>{t("filters.filtersHeader")}</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>
          <FormSection title={t("filters.filtersHeader")}>{children}</FormSection>
        </DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
