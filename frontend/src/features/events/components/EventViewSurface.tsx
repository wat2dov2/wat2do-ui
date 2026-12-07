import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Skeleton } from "@/shared/ui/skeleton";
import { PageBleed } from "@/shared/layout/page-bleed";

type EventViewSurfaceProps = ComponentProps<"div"> & { variant?: "calendar" | "map" | "world" };

const VARIANT_CLASS = {
  calendar: "h-[min(75vh,44rem)] min-h-96 rounded-xl border border-border",
  map: "min-h-0 flex-1 rounded-xl border border-border",
  // A 3D campus world runs edge to edge across the page, under the floating filter bar,
  // so its own controls and panel start below the bar (--event-view-inset-top, the header's --listing-overlay-rise).
  world: "min-h-0 flex-1 [--event-view-inset-top:4rem]",
};

/** Exploration views share one themed surface; the maps fill their flex viewport. */
export function EventViewSurface({ variant = "calendar", ...props }: EventViewSurfaceProps) {
  const surface = <div data-slot="event-view-surface" data-view={variant === "world" ? "map" : variant} className={`relative w-full overflow-hidden bg-surface text-foreground ${VARIANT_CLASS[variant]}`} {...props} />;
  return variant === "world" ? <PageBleed className="flex min-h-0 flex-1 flex-col">{surface}</PageBleed> : surface;
}

/** The view before its events arrive; `children` lie over it (a failed load's notice). */
export function EventViewSkeleton({ variant, children }: Pick<EventViewSurfaceProps, "variant" | "children">) {
  const { t } = useTranslation();
  return <EventViewSurface variant={variant} role="status" aria-label={t("common.loading")}><Skeleton className="h-full w-full" />{children}</EventViewSurface>;
}
