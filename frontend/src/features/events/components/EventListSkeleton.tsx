import type { ReactNode } from "react";
import { EventCardSkeleton } from "@/features/events/components/EventCardSkeleton";
import { controlBox } from "@/shared/config/controlBox";
import { CARD_GRID_CLASS } from "@/shared/constants/ui";
import { SkeletonLine } from "@/shared/ui/skeleton";

/** A date section's heading, over its cards in the list and over their placeholders here. */
export const DATE_SECTION_HEADING_CLASS = "text-base font-normal tracking-normal text-foreground";

interface EventListSkeletonProps {
  /** A heading line over the cards, for a list that groups its events by date. */
  withDateHeading?: boolean;
  /** Says the events could not be loaded; shown over the placeholders. */
  loadFailureNotice?: ReactNode;
}

/**
 * The event list before its events arrive: a screen of card placeholders.
 * Its own module, without the list's code, so a whole-page skeleton that holds
 * it (the club page's, drawn by the root loading state) stays light.
 */
export function EventListSkeleton({ withDateHeading = false, loadFailureNotice }: EventListSkeletonProps) {
  return (
    // Once the load has failed nothing is busy, and the notice must be announced.
    <div className="relative space-y-5" aria-busy={loadFailureNotice ? undefined : true}>
      {/* First, so the section stays the last child and keeps its spacing. */}
      {loadFailureNotice}
      <section className="space-y-2.5">
        {withDateHeading ? (
          <h2 data-skeleton-key="date-heading" className={DATE_SECTION_HEADING_CLASS}>
            <SkeletonLine className="w-28" />
          </h2>
        ) : null}
        <div className={CARD_GRID_CLASS}>
          {Array.from({ length: controlBox.eventDiscovery.initialRenderCount }, (_, i) => (
            <EventCardSkeleton key={i} />
          ))}
        </div>
      </section>
    </div>
  );
}
