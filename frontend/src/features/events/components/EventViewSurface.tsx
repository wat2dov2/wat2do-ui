import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import { Stack } from "@/shared/layout/stack";
import { Skeleton } from "@/shared/ui/skeleton";

type EventViewSurfaceProps = ComponentProps<"div"> & { variant?: "calendar" | "map" | "world" };

// The maps take most of the screen, so the page still scrolls to what sits above and below them.
const MAP_CLASS = "h-[max(75dvh,24rem)] rounded-xl border border-border";
const MAP_HOLD_CLASS = "min-h-[max(75dvh,24rem)]";

const VARIANT_CLASS = {
  calendar: "h-[min(75vh,44rem)] min-h-96 rounded-xl border border-border",
  map: MAP_CLASS,
  // A school with a 3D campus runs its maps under the floating filter bar, so their pins, controls and place
  // card start below the bar (--event-view-inset-top: its 0.75rem inset, 2rem row and a 0.75rem gap).
  world: `${MAP_CLASS} [--event-view-inset-top:3.5rem]`,
};

/** Exploration views share one themed surface. */
export function EventViewSurface({ variant = "calendar", ...props }: EventViewSurfaceProps) {
  return <div data-slot="event-view-surface" data-view={variant === "world" ? "map" : variant} className={`relative w-full overflow-hidden bg-surface text-foreground ${VARIANT_CLASS[variant]}`} {...props} />;
}

/** A map and, under it, how many of the listed events it has no place for, so none seems lost. */
export function EventMapSurface({ missing, ...props }: Pick<EventViewSurfaceProps, "variant" | "children"> & { missing: number }) {
  const { t } = useTranslation();
  return (
    <Stack gap={2}>
      <EventViewSurface aria-label={t("events.views.map")} {...props} />
      {missing > 0 ? <p className="text-sm text-muted-foreground">{t("events.views.notOnMap", { events: t("events.views.placeEvents", { count: missing }) })}</p> : null}
    </Stack>
  );
}

/**
 * Keeps a map's height while one map takes another's place. Safari lays the
 * page out between the two, and a page gone short sends the reader to its top.
 */
export function EventMapHold({ children }: Pick<EventViewSurfaceProps, "children">) {
  return <div data-slot="event-map-hold" className={MAP_HOLD_CLASS}>{children}</div>;
}

/** The view before its events arrive; `children` lie over it (a failed load's notice). */
export function EventViewSkeleton({ variant, children }: Pick<EventViewSurfaceProps, "variant" | "children">) {
  const { t } = useTranslation();
  return <EventViewSurface variant={variant} role="status" aria-label={t("common.loading")}><Skeleton className="h-full w-full" />{children}</EventViewSurface>;
}
