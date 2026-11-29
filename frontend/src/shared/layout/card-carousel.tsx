"use client";

import { Children, isValidElement, useCallback, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { useTranslation } from "react-i18next";
import { Section } from "@/shared/layout/section";
import { Button } from "@/shared/ui/button";

const ITEM_CLASSES = {
  // Phones show two cards and the edge of a third; wider screens keep the grid's card width.
  cards: "flex w-[calc((100%-1rem)/2.25)] min-w-0 shrink-0 snap-start min-[480px]:w-52 lg:w-56",
  // Phones show one poster card and the edge of the next; wider screens show several side by side.
  feature: "flex w-[78%] min-w-0 shrink-0 snap-start min-[480px]:w-80 lg:w-[22rem]",
} as const;

/**
 * A die-cut sticker (Tony, 2026-11-28): a white outline traced by four offset
 * shadows, a small soft drop shadow, and a tilt. Hovering the title springs it up
 * and tips it the other way. Its negative margin keeps the title row as tall as a
 * plain title, so a row and its skeleton line up.
 */
const STICKER_CLASS =
  "-my-2 size-9 shrink-0 rotate-[8deg] select-none transition-transform duration-300 ease-[cubic-bezier(0.34,1.8,0.5,1)] motion-safe:group-hover/title:-translate-y-0.5 motion-safe:group-hover/title:scale-115 motion-safe:group-hover/title:-rotate-[10deg] [filter:drop-shadow(1.25px_0_0_#fff)_drop-shadow(-1.25px_0_0_#fff)_drop-shadow(0_1.25px_0_#fff)_drop-shadow(0_-1.25px_0_#fff)_drop-shadow(0_1px_1.5px_rgb(0_0_0/0.22))]";

/** Within this many pixels of an end, the row counts as being at it. */
const EDGE_TOLERANCE_PX = 4;
/** An arrow moves the row most of a screen, so the last card shown stays in view as a cue. */
const PAGE_FRACTION = 0.9;

interface CardCarouselProps {
  title: string;
  /** A small 3D sticker after the title (an image under `public/images/stickers`), tilted like a die-cut sticker. */
  sticker?: string;
  /** The cards are placeholders for ones still loading. */
  busy?: boolean;
  /**
   * `cards` keeps the grid's card width; `feature` holds tall poster cards,
   * most of a phone's width with the next one peeking in, and a fixed width on
   * wider screens so a card never stretches across a wide one.
   */
  size?: keyof typeof ITEM_CLASSES;
  /** One card per child, in order. */
  children: ReactNode;
}

interface RowEdges {
  atStart: boolean;
  atEnd: boolean;
}

/**
 * The row's ends as the reader sees them. In a right-to-left page the row starts
 * at its right edge and scrolls to negative offsets, so distances are absolute.
 */
function readEdges(row: HTMLElement): RowEdges {
  const travelled = Math.abs(row.scrollLeft);
  return {
    atStart: travelled <= EDGE_TOLERANCE_PX,
    atEnd: travelled >= row.scrollWidth - row.clientWidth - EDGE_TOLERANCE_PX,
  };
}

/**
 * A titled row of cards that scrolls sideways: swiped on touch screens, moved
 * by arrow buttons with a mouse, and snapping so a card is never left half cut
 * at the row's start. Cards keep the grid's width, so the same card fits both.
 */
export function CardCarousel({ title, sticker, busy = false, size = "cards", children }: CardCarouselProps) {
  const { t } = useTranslation();
  const rowRef = useRef<HTMLDivElement>(null);
  // The server cannot measure the row, so it draws the arrows a full row has.
  const [edges, setEdges] = useState<RowEdges>({ atStart: true, atEnd: false });
  const cards = Children.toArray(children);

  const syncEdges = useCallback(() => {
    const row = rowRef.current;
    if (!row) return;
    const next = readEdges(row);
    setEdges(current => current.atStart === next.atStart && current.atEnd === next.atEnd ? current : next);
  }, []);

  useLayoutEffect(() => {
    const row = rowRef.current;
    if (!row) return;
    syncEdges();
    const observer = typeof ResizeObserver === "undefined" ? null : new ResizeObserver(syncEdges);
    observer?.observe(row);
    return () => observer?.disconnect();
  }, [cards.length, syncEdges]);

  const scrollByPage = (direction: 1 | -1) => {
    const row = rowRef.current;
    if (!row) return;
    const forward = getComputedStyle(row).direction === "rtl" ? -1 : 1;
    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    row.scrollBy({ left: direction * forward * row.clientWidth * PAGE_FRACTION, behavior: reducedMotion ? "auto" : "smooth" });
  };

  const fits = edges.atStart && edges.atEnd;

  return (
    <Section
      title={sticker ? (
        <span className="group/title inline-flex items-center gap-3">
          {title}
          <img src={sticker} alt="" aria-hidden="true" width={36} height={36} decoding="async" data-slot="title-sticker" className={STICKER_CLASS} />
        </span>
      ) : title}
      aria-busy={busy || undefined}
      actions={<>
        {/* Touch screens swipe the row, so only a mouse gets arrows. */}
        {fits ? null : <>
          <Button variant="outline" size="icon-sm" className="hidden pointer-fine:inline-flex" aria-label={t("common.scrollBack")} disabled={edges.atStart} onClick={() => scrollByPage(-1)}>
            <ChevronLeft className="rtl:rotate-180" />
          </Button>
          <Button variant="outline" size="icon-sm" className="hidden pointer-fine:inline-flex" aria-label={t("common.scrollForward")} disabled={edges.atEnd} onClick={() => scrollByPage(1)}>
            <ChevronRight className="rtl:rotate-180" />
          </Button>
        </>}
      </>}
    >
      {/* The vertical padding keeps a hovered card's shadow inside the scrolling box, which clips it. */}
      <div
        ref={rowRef}
        role="list"
        aria-label={title}
        onScroll={syncEdges}
        data-slot="card-carousel"
        className="no-visible-scrollbar -my-3 flex snap-x snap-mandatory gap-x-4 overflow-x-auto overscroll-x-contain py-3 sm:gap-x-5"
      >
        {cards.map((card, index) => (
          <div key={isValidElement(card) && card.key !== null ? card.key : index} role="listitem" className={ITEM_CLASSES[size]}>
            {card}
          </div>
        ))}
      </div>
    </Section>
  );
}
