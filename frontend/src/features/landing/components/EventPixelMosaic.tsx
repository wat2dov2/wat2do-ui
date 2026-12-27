"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import Image from "next/image";
import navLogo from "@/assets/wat2do-logo-nav.webp";
import { useRequestSchool } from "@/app/client-providers";
import type { MosaicEventCard } from "@/features/landing/components/MosaicEventCard";
import { useHeldSquare } from "@/features/landing/hooks/useHeldSquare";
import { loadSchoolMosaic, schoolMosaicUrl } from "@/features/landing/lib/eventMosaicAtlas";
import {
  startEventPixelMosaic,
  type MosaicButton,
  type MosaicButtonLayout,
  type MosaicController,
  type MosaicLook,
} from "@/features/landing/lib/eventPixelMosaic";
import { useDarkMode } from "@/shared/hooks/useDarkMode";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { getSchoolColors } from "@/shared/lib/schoolBranding";
import { cn } from "@/shared/lib/utils";
import type { Event } from "@/shared/types";

/**
 * Small squares with half-pixel gutters, a few changing every second: each square
 * keeps its poster about 20 s on average (Tony, 2026-12-12: the events making up the
 * logo changed too often at 40% of squares a second). The atlas holds 32 px posters,
 * over twice the square, so squares stay crisp on 2x and 3x screens.
 */
const LOOK: MosaicLook = { tileSize: 12, gutter: 0.5, swapsPerSecond: 0.05 };

interface EventPixelMosaicProps {
  /**
   * CSS pixels per square, for a mosaic that is only a backdrop and can show
   * its posters larger; LOOK's size when left out. Past 16 the 32 px atlas is
   * stretched on a 2x screen, softly enough up to about 24.
   */
  tileSize?: number;
  /** Every square in full colour instead of muted grey around the logo and headline. */
  fullColour?: boolean;
  /**
   * The mosaic is the first thing its page shows: the file with its first
   * paint is preloaded with the page, so it can draw as soon as the page runs.
   */
  priority?: boolean;
  /** The element the Wat2Do logo is drawn behind, in the same card; none draws no logo. */
  logoRegion?: RefObject<HTMLElement | null>;
  /**
   * A headline to spell in the grid's cells, below the logo if there is one,
   * at the top of `region`, in the pixel font: the lead on one line and a
   * phrase on the next, the phrases taking turns every PHRASE_MS. `onLayout`
   * gives its height so the page can size the region; on narrow screens the
   * squares shrink until the widest line fits.
   */
  title?: {
    lead: string;
    phrases: readonly string[];
    region: RefObject<HTMLElement | null>;
    onLayout: (height: number) => void;
  };
  /**
   * Buttons spelled in the grid's squares at the top of `region`, each label
   * in a border of squares; `hover` respells that one as its hover label.
   * `onLayout` says where they landed, or null when they do not fit.
   */
  buttons?: {
    items: readonly MosaicButton[];
    region: RefObject<HTMLElement | null>;
    hover: number | null;
    onLayout: (layout: MosaicButtonLayout | null) => void;
  };
  /** Resting the mouse on a square shows the event its poster is from, as its event card; a position's poster shows none. */
  eventCards?: boolean;
}

/** How long each headline phrase stays, long enough to read without the words feeling restless. */
const PHRASE_MS = 9000;

/**
 * A grid of the school's own event and position posters (Tony, 2026-12-25), or
 * of plain squares in its colours while it has too few. Fills its positioned
 * parent and is decorative. Nothing downloads until it nears the viewport; an 8 px copy
 * paints first and the sharp atlas follows. Under reduced motion it is a still
 * mosaic. The event cards, and the events they show, load once the mouse
 * first reaches a mosaic that has them.
 */
export function EventPixelMosaic({ priority = false, tileSize = LOOK.tileSize, fullColour = false, logoRegion, title, buttons, eventCards = false }: EventPixelMosaicProps) {
  const canvasRef = useRef<HTMLCanvasElement>(null);
  const controllerRef = useRef<MosaicController | null>(null);
  const [ready, setReady] = useState(false);
  const { held, release, onPointerMove } = useHeldSquare(controllerRef);
  const school = useRequestSchool();
  const branding = useSchoolDirectory().schoolBySlug.get(school);
  const loadMosaic = useCallback(() => loadSchoolMosaic(school, branding && getSchoolColors(branding)), [school, branding]);
  const [cards, setCards] = useState<{ Card: typeof MosaicEventCard; events: (Event | null)[] } | null>(null);
  const cardRequested = useRef(false);
  const loadCards = async () => {
    const { loadEvents } = await loadMosaic();
    if (!loadEvents) return;
    const [{ MosaicEventCard: Card }, events] = await Promise.all([
      import("@/features/landing/components/MosaicEventCard"),
      loadEvents(),
    ]);
    setCards({ Card, events });
  };
  // The cards load at the mouse's first move, not as it enters: a mouse already over the mosaic
  // when the page becomes interactive never enters it. Without the cards the mosaic is only a
  // backdrop, so a failed load is let go. A touch cannot rest on a square, so it shows none.
  const trackPointer = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    if (!cardRequested.current) {
      cardRequested.current = true;
      void loadCards().catch(() => {});
    }
    onPointerMove(event);
  };
  // A theme switch redraws the mosaic, so the headline's posters always stand out from the page.
  const { isDarkMode } = useDarkMode();
  const titleRef = useRef(title);
  const buttonsRef = useRef(buttons);
  useEffect(() => {
    titleRef.current = title;
    buttonsRef.current = buttons;
  }, [title, buttons]);
  // The mosaic restarts only when the words it spells change, not on every render.
  const titleWords = [
    ...(title ? [title.lead, ...title.phrases] : []),
    ...(buttons?.items.flatMap(({ label, hoverLabel }) => [label, hoverLabel]) ?? []),
  ].join("\n");
  const hover = buttons?.hover ?? null;
  useEffect(() => {
    controllerRef.current?.setHover(hover);
  }, [hover]);

  useEffect(() => {
    const canvas = canvasRef.current;
    if (!canvas) return;
    const motion = window.matchMedia("(prefers-reduced-motion: reduce)");
    let controller: MosaicController | null = null;
    let cancelled = false;

    const regionOf = (element: HTMLElement | null | undefined) => {
      if (!element) return null;
      const box = element.getBoundingClientRect();
      const origin = canvas.getBoundingClientRect();
      return { left: box.left - origin.left, top: box.top - origin.top, width: box.width, height: box.height };
    };
    const headline = titleRef.current;
    const spelledButtons = buttonsRef.current;

    const start = async () => {
      const { posters, logoMask, logoColours, firstAtlas, loadFullAtlas } = await loadMosaic();
      if (cancelled) return;
      controller?.stop();
      controller = startEventPixelMosaic(canvas, firstAtlas, { ...LOOK, tileSize, fullColour }, !motion.matches, {
        posters,
        logoMask,
        logoColours,
        logoRegion: () => regionOf(logoRegion?.current),
        onDark: isDarkMode,
        title: headline && {
          lead: headline.lead,
          phrases: headline.phrases,
          phraseMs: PHRASE_MS,
          region: () => regionOf(headline.region.current),
          onLayout: (height) => titleRef.current?.onLayout(height),
        },
        buttons: spelledButtons && {
          items: spelledButtons.items,
          region: () => regionOf(spelledButtons.region.current),
          onLayout: (layout) => buttonsRef.current?.onLayout(layout),
        },
        onRelayout: release,
      });
      controllerRef.current = controller;
      controller.setHover(buttonsRef.current?.hover ?? null);
      setReady(true);
      if (!loadFullAtlas) return;
      const full = await loadFullAtlas();
      if (!cancelled) controller.setAtlas(full);
    };
    const restart = () => void start().catch(() => {});

    // Wait until the mosaic is about to scroll into view before fetching anything.
    const nearby = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      nearby.disconnect();
      restart();
    }, { rootMargin: "400px" });
    nearby.observe(canvas);
    motion.addEventListener("change", restart);
    return () => {
      cancelled = true;
      controllerRef.current = null;
      nearby.disconnect();
      motion.removeEventListener("change", restart);
      controller?.stop();
    };
    // titleWords stands in for the headline and buttons, which are read through refs.
  }, [loadMosaic, logoRegion, titleWords, isDarkMode, tileSize, fullColour, release]);

  const heldEvent = held && cards?.events[held.poster];

  return (
    // Until the first atlas paints, the face is a plain card in the skeleton tone the rest
    // of the app loads with, with the Wat2Do logo in its centre.
    <div
      aria-hidden="true"
      className={cn("absolute inset-0 overflow-hidden", !eventCards && "pointer-events-none", !ready && "bg-muted")}
      {...(eventCards && { onPointerMove: trackPointer, onPointerLeave: release })}
    >
      {/* React hoists this into the page's head. */}
      {priority ? <link rel="preload" as="fetch" crossOrigin="anonymous" href={schoolMosaicUrl(school)} /> : null}
      {ready ? null : (
        <div className="absolute inset-0 grid place-items-center">
          <Image src={navLogo} alt="" width={68} height={48} loading="eager" className="h-12 w-[68px] object-contain" />
        </div>
      )}
      <canvas
        ref={canvasRef}
        data-slot="event-pixel-mosaic"
        className={cn("block motion-safe:transition-opacity motion-safe:duration-150", ready ? "opacity-100" : "opacity-0")}
      />
      {heldEvent && cards ? <cards.Card square={held} event={heldEvent} /> : null}
    </div>
  );
}
