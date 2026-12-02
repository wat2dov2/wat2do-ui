"use client";

import { EventPixelMosaic } from "@/features/landing/components/EventPixelMosaic";

/**
 * Twice the landing's squares (Tony, 2026-12-02: "like the landing page
 * without the animated text but larger squares").
 */
const TILE_SIZE = 24;

/**
 * The poster mosaic beside the sign-in card: the landing hero's pixel mosaic
 * of real event posters, edge to edge, with no headline, buttons or logo. It
 * is decorative, and hidden below `lg`, where its atlas is never fetched.
 */
export function AuthHeroPanel() {
  return (
    <section
      aria-hidden="true"
      data-testid="auth-hero-mosaic"
      className="hidden lg:block relative flex-1 min-h-full border-l border-border bg-surface-elevated overflow-hidden"
    >
      <EventPixelMosaic tileSize={TILE_SIZE} fullColour />
    </section>
  );
}
