import type { MosaicRect, MosaicSquare } from "@/features/landing/lib/eventPixelMosaic";

/** The card's widest, its padding and border included: a browse grid card's width. */
const CARD_MAX_WIDTH = 256;
/** Between the square and its card. */
const CARD_GAP = 10;
/** Between the card and the edges of the area it stays in. */
const CARD_MARGIN = 12;

/** The largest square any mosaic draws, which a card beside a middle square must leave room for. */
const SQUARE_MAX_SIZE = 32;

/** How far the outline around a hovered square reaches past it (its ring and outline, 2 px each). */
const OUTLINE_WIDTH = 4;

/** Where a hovered square's outline goes: around the square, or just inside the area where the square touches its edge. */
export function squareOutline(square: Pick<MosaicSquare, "left" | "top" | "size">, area: MosaicRect): MosaicRect {
  const left = Math.max(square.left, area.left + OUTLINE_WIDTH);
  const top = Math.max(square.top, area.top + OUTLINE_WIDTH);
  return {
    left,
    top,
    width: Math.min(square.left + square.size, area.left + area.width - OUTLINE_WIDTH) - left,
    height: Math.min(square.top + square.size, area.top + area.height - OUTLINE_WIDTH) - top,
  };
}

/** The card's width in an area: narrower where a square in the middle would leave a full one no room on either side. */
export function mosaicCardWidth(area: MosaicRect): number {
  return Math.min(CARD_MAX_WIDTH, Math.floor((area.width - SQUARE_MAX_SIZE) / 2 - CARD_GAP - CARD_MARGIN));
}

/**
 * Where a hovered square's card goes, in the square's own coordinates: to its
 * right, or to its left where the right has no room, so it never covers the
 * square; level with the square, but always whole inside `area`.
 */
export function placeMosaicCard(
  square: Pick<MosaicSquare, "left" | "top" | "size">,
  card: { width: number; height: number },
  area: MosaicRect,
): { left: number; top: number } {
  const right = square.left + square.size + CARD_GAP;
  const fitsRight = right + card.width + CARD_MARGIN <= area.left + area.width;
  const level = square.top + (square.size - card.height) / 2;
  const lowest = area.top + area.height - CARD_MARGIN - card.height;
  return {
    left: fitsRight ? right : square.left - CARD_GAP - card.width,
    top: Math.round(Math.max(area.top + CARD_MARGIN, Math.min(level, lowest))),
  };
}
