"use client";

import { useLayoutEffect, useMemo, useRef } from "react";
import { EventCard } from "@/features/events/components/EventCard";
import type { HeldSquare } from "@/features/landing/hooks/useHeldSquare";
import { mosaicCardWidth, placeMosaicCard, squareOutline } from "@/features/landing/lib/mosaicCardPlacement";
import { mosaicEvent } from "@/features/landing/lib/mosaicEvents";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";

/**
 * The event card of the mosaic square the pointer rests on, floating beside it
 * like a tooltip, and the outline that shows which square it is. The pointer
 * passes through both, so the squares under the card can still be reached.
 */
export function MosaicEventCard({ square }: { square: HeldSquare }) {
  const floating = useRef<HTMLDivElement>(null);
  const { schoolBySlug } = useSchoolDirectory();
  const event = useMemo(() => mosaicEvent(square.poster), [square.poster]);
  const width = mosaicCardWidth(square.area);

  // Before paint, since where it goes depends on how tall the card turned out.
  useLayoutEffect(() => {
    const card = floating.current;
    if (!card) return;
    const { left, top } = placeMosaicCard(square, { width, height: card.offsetHeight }, square.area);
    card.style.left = `${left}px`;
    card.style.top = `${top}px`;
  }, [square, width]);

  // The card prints times on its school's clock, which the page does not have when the schools failed to load.
  if (!event.school || !schoolBySlug.has(event.school)) return null;

  return (
    <>
      {/* Two tones, so the outline stands out from dark, light and blue posters alike. */}
      <div
        data-slot="mosaic-held-square"
        style={squareOutline(square, square.area)}
        className="pointer-events-none absolute z-10 ring-2 ring-background outline-2 outline-offset-2 outline-foreground"
      />
      <div
        ref={floating}
        data-slot="mosaic-event-card"
        data-event-id={event.id}
        style={{ width }}
        className="pointer-events-none absolute z-20 rounded-2xl border border-border bg-surface p-2 shadow-lg motion-safe:animate-in motion-safe:fade-in-0 motion-safe:duration-150"
      >
        <EventCard key={event.id} event={event} interactive={false} imagePriority />
      </div>
    </>
  );
}
