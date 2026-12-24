import React from "react";
import { useTranslation } from "react-i18next";
import { SlidersHorizontal } from "lucide-react";
import { Button } from "@/shared/ui/button";
import { FilterClearButton } from "@/shared/ui/filter-clear-button";
import { DrawerBody } from "@/shared/layout";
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
  onClearFilters?: () => void;
  /** Just "More" and how many of the drawer's filters are on; the row beside it shows each one, and Reset. */
  short?: boolean;
  children: React.ReactNode;
}

export function MoreFiltersButton({
  open,
  onOpenChange,
  filterCount,
  onClearFilters,
  short = false,
  children,
}: MoreFiltersButtonProps) {
  const { t } = useTranslation();
  return (
    <Drawer open={open} onOpenChange={onOpenChange}>
      {short ? (
        <Button
          activation="click"
          variant={open || filterCount > 0 ? "primary" : "outline"}
          size="sm"
          className="hit-area"
          onClick={() => onOpenChange(!open)}
          aria-expanded={open}
          aria-haspopup="dialog"
          aria-label={filterCount > 0 ? `${t("common.moreFilters")} (${filterCount})` : t("common.moreFilters")}
        >
          <SlidersHorizontal aria-hidden="true" />
          {t("filters.more")}
          {filterCount > 0 ? <span className="tabular-nums">{filterCount}</span> : null}
        </Button>
      ) : (
        <div className="relative w-fit">
          <Button
            activation="click"
            variant={open || filterCount > 0 ? "primary" : "outline"}
            size="sm"
            onClick={() => onOpenChange(!open)}
            aria-expanded={open}
            className={filterCount > 0 ? "pr-11" : undefined}
          >
            {t("common.moreFilters")}
          </Button>
          {filterCount > 0 && (
            <FilterClearButton
              count={filterCount}
              label={t("common.clearFilters", "Clear filters")}
              onClick={() => onClearFilters?.()}
              className="absolute top-1/2 right-1 -translate-y-1/2"
            />
          )}
        </div>
      )}
      <DrawerContent className="max-w-sm!">
        <DrawerHeader className="sr-only">
          <DrawerTitle>{t("common.moreFilters")}</DrawerTitle>
          <DrawerDescription>{t("filters.filtersHeader")}</DrawerDescription>
        </DrawerHeader>
        <DrawerBody>{children}</DrawerBody>
      </DrawerContent>
    </Drawer>
  );
}
