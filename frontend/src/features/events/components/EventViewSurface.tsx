import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Skeleton } from "@/shared/ui/skeleton";

type EventViewSurfaceProps = ComponentProps<"div"> & { variant?: "calendar" | "map" | "world" | "beside" };

const VARIANT_CLASS = {
  calendar: "h-[min(75vh,44rem)] min-h-96 rounded-xl border border-border",
  map: "min-h-0 flex-1 rounded-xl border border-border",
  // A 3D campus world runs under the floating filter bar, so its pins and place card
  // start below the bar (--event-view-inset-top: its 0.75rem inset, 2rem row and a 0.75rem gap).
  world: "min-h-0 flex-1 rounded-xl border border-border [--event-view-inset-top:3.5rem]",
  // A 3D campus world beside the events list fills its panel, edge to edge, set off from the list by a rule.
  beside: "h-full border-s border-border",
};

/** Exploration views share one themed surface; the maps fill their flex viewport. */
export function EventViewSurface({ variant = "calendar", ...props }: EventViewSurfaceProps) {
  return <div data-slot="event-view-surface" data-view={variant === "world" || variant === "beside" ? "map" : variant} className={`relative w-full overflow-hidden bg-surface text-foreground ${VARIANT_CLASS[variant]}`} {...props} />;
}

/** The view before its events arrive; `children` lie over it (a failed load's notice). */
export function EventViewSkeleton({ variant, children }: Pick<EventViewSurfaceProps, "variant" | "children">) {
  const { t } = useTranslation();
  return <EventViewSurface variant={variant} role="status" aria-label={t("common.loading")}><Skeleton className="h-full w-full" />{children}</EventViewSurface>;
}
