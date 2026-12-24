"use client";

import { useCallback, useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type RefObject } from "react";
import type { MosaicController, MosaicRect, MosaicSquare } from "@/features/landing/lib/eventPixelMosaic";

/** How long the pointer rests on a square before the first card shows, so crossing the mosaic shows nothing. */
const FIRST_CARD_DELAY_MS = 120;
/**
 * How long it stays on the next square before an open card moves there: too
 * short to notice, long enough that a sweep across the grid does not load the
 * poster of every square it crosses.
 */
const NEXT_CARD_DELAY_MS = 40;

/** The square under a resting pointer, the poster it keeps meanwhile, and the part of the mosaic that is on screen. */
export interface HeldSquare extends MosaicSquare {
  poster: number;
  area: MosaicRect;
}

/** The part of the mosaic inside the window, in the mosaic's own coordinates. */
function visibleArea(mosaic: DOMRect): MosaicRect {
  const left = Math.max(0, -mosaic.left);
  const top = Math.max(0, -mosaic.top);
  return {
    left,
    top,
    width: Math.min(mosaic.width, window.innerWidth - mosaic.left) - left,
    height: Math.min(mosaic.height, window.innerHeight - mosaic.top) - top,
  };
}

/**
 * Which of a mosaic's squares the pointer rests on. The square stops swapping
 * posters from the moment it is held, so what the page says about it stays
 * true. A touch cannot rest, so it holds nothing.
 */
export function useHeldSquare(controllerRef: RefObject<MosaicController | null>) {
  const [held, setHeld] = useState<HeldSquare | null>(null);
  /** The square under the pointer, held or about to be. */
  const pointed = useRef<number | null>(null);
  const timer = useRef<number | undefined>(undefined);

  const release = useCallback(() => {
    window.clearTimeout(timer.current);
    pointed.current = null;
    controllerRef.current?.hold(null);
    setHeld(null);
  }, [controllerRef]);

  useEffect(() => () => window.clearTimeout(timer.current), []);

  const onPointerMove = (event: ReactPointerEvent<HTMLElement>) => {
    if (event.pointerType === "touch") return;
    const mosaic = event.currentTarget.getBoundingClientRect();
    const square = controllerRef.current?.squareAt(event.clientX - mosaic.left, event.clientY - mosaic.top);
    if (!square) {
      release();
      return;
    }
    if (square.index === pointed.current) return;
    pointed.current = square.index;
    window.clearTimeout(timer.current);
    timer.current = window.setTimeout(() => {
      const poster = controllerRef.current?.hold(square.index) ?? null;
      setHeld(poster === null ? null : { ...square, poster, area: visibleArea(mosaic) });
    }, held ? NEXT_CARD_DELAY_MS : FIRST_CARD_DELAY_MS);
  };

  return { held, release, onPointerMove };
}
