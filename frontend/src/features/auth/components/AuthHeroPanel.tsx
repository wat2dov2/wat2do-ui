"use client";

import { useRef } from "react";
import { EventPixelMosaic } from "@/features/landing/components/EventPixelMosaic";

/**
 * Twice the landing's squares (Tony, 2026-12-02: "like the landing page
 * without the animated text but larger squares").
 */
const TILE_SIZE = 24;

/**
 * The poster mosaic beside the sign-in card: the landing hero's pixel mosaic
 * of real event posters, edge to edge, spelling the Wat2Do logo in its middle
 * the way the landing does (Tony, 2026-12-07), with no headline or buttons.
 * Hovering a square shows its event's card beside it (Tony, 2026-12-23). It is
 * decorative, and hidden below `lg`, where its atlas is never fetched.
 */
export function AuthHeroPanel() {
  const logoRegion = useRef<HTMLDivElement>(null);

  return (
    <section
      aria-hidden="true"
      data-testid="auth-hero-mosaic"
      className="hidden lg:block relative flex-1 min-h-full border-l border-border bg-surface-elevated overflow-hidden"
    >
      <EventPixelMosaic tileSize={TILE_SIZE} fullColour logoRegion={logoRegion} eventCards />
      {/* Where the mosaic draws the logo: centred, most of the panel's width, in the logo's own proportions. */}
      <div
        ref={logoRegion}
        className="pointer-events-none absolute top-1/2 left-1/2 aspect-[240/171] w-[96%] max-w-[1200px] -translate-x-1/2 -translate-y-1/2"
      />
    </section>
  );
}
