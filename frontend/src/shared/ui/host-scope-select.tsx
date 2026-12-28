import { useState } from "react";
import { useTranslation } from "react-i18next";
import { ChevronDown } from "lucide-react";
import { DEFAULT_HOST_SCOPE, EVENT_HOST_SCOPES } from "@/shared/constants/eventFilters";
import type { EventHostScope } from "@/shared/types";
import { Button } from "@/shared/ui/button";
import { Popover, PopoverContent, PopoverTrigger } from "@/shared/ui/popover";

interface HostScopeSelectProps {
  value: EventHostScope;
  onChange: (scope: EventHostScope) => void;
}

/**
 * The host chip of the events and clubs pages' filter rows: whose events, or
 * which organizations, the page lists, the clubs' alone until the reader picks
 * another. Both pages share the one choice (`hostScope` in the search store),
 * which the events page's varsity games chip can widen while it is on
 * (`resolveHostScope`).
 */
export function HostScopeSelect({ value, onChange }: HostScopeSelectProps) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger activation="click" asChild>
        <Button
          activation="click"
          type="button"
          size="sm"
          variant={value === DEFAULT_HOST_SCOPE ? "outline" : "primary"}
          aria-expanded={open}
          aria-haspopup="listbox"
        >
          {t(`filters.hostScope.${value}`)}
          <ChevronDown aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent data-activation="click" variant="menu" align="start">
        <div role="listbox" aria-label={t("filters.hostScope.label")}>
          {EVENT_HOST_SCOPES.map((scope) => (
            <Button
              activation="click"
              key={scope}
              type="button"
              role="option"
              size="sm"
              variant={scope === value ? "primary" : "ghost"}
              aria-selected={scope === value}
              className="w-full justify-start"
              onClick={() => {
                onChange(scope);
                setOpen(false);
              }}
            >
              {t(`filters.hostScope.${scope}`)}
            </Button>
          ))}
        </div>
      </PopoverContent>
    </Popover>
  );
}
