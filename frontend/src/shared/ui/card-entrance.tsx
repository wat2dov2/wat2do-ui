"use client";

import { useEffect, useRef, type ReactNode } from "react";

/** Details marked data-settle (badges) trail the card by this much as it settles. */
const SETTLE_LAG_MS = 50;

/** The entrance runs the longest interface motion (300ms) on the entering curve, both from styles/motion.css. */
function entranceTiming() {
  const style = getComputedStyle(document.documentElement);
  return {
    duration: parseFloat(style.getPropertyValue("--motion-max")),
    easing: style.getPropertyValue("--ease-out-ui").trim(),
    fill: "backwards",
  } as const;
}

/**
 * Cards that have already made their entrance, by `entryKey`. A card can remount
 * while the reader browses (a list refreshes, a section regroups, the reader comes
 * back to the page); it should simply be there, not rise in a second time.
 */
const enteredKeys = new Set<string>();

interface CardEntranceProps {
  children: ReactNode;
  className?: string;
  /** Carried by this element, so a grid needs no separate wrapper for it. */
  role?: string;
  /** Stable identity of the card (for example `event-12`), so it enters only once per visit. */
  entryKey?: string;
}

/**
 * The entrance a card makes when it first appears in a grid: it rises and fades in
 * rather than snapping in, the same way everywhere.
 *
 * Server-rendered cards are visible immediately, including without JavaScript.
 * Only cards below the first viewport animate as they scroll into view, each the
 * moment it shows: a delay would leave a fast reader looking at empty cells.
 * The browser owns this optional effect, so animation never delays first paint.
 */
export function CardEntrance({
  children,
  className,
  role,
  entryKey,
}: CardEntranceProps) {
  const elementRef = useRef<HTMLDivElement>(null);
  const hasEntered = useRef(false);

  useEffect(() => {
    const element = elementRef.current;
    if (!element || hasEntered.current) return;
    const markEntered = () => {
      hasEntered.current = true;
      if (entryKey) enteredKeys.add(entryKey);
    };
    if (entryKey && enteredKeys.has(entryKey)) {
      hasEntered.current = true;
      return;
    }

    const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
    const bounds = element.getBoundingClientRect();
    if (reducedMotion.matches || bounds.top < window.innerHeight) {
      markEntered();
      return;
    }

    let animations: Animation[] = [];
    const observer = new IntersectionObserver(([entry]) => {
      if (!entry.isIntersecting) return;
      markEntered();
      observer.disconnect();
      const timing = entranceTiming();
      animations = [
        element.animate(
          [{ opacity: 0, transform: "translateY(20px)" }, { opacity: 1, transform: "translateY(0)" }],
          timing,
        ),
        ...Array.from(element.querySelectorAll("[data-settle]"), (detail) =>
          detail.animate(
            [{ translate: "0 6px" }, { translate: "0 0" }],
            { ...timing, delay: SETTLE_LAG_MS },
          ),
        ),
      ];
    }, { threshold: 0.1 });
    const stop = () => {
      observer.disconnect();
      animations.forEach((animation) => animation.cancel());
    };
    const handleMotionChange = () => {
      if (reducedMotion.matches) {
        markEntered();
        stop();
      }
    };
    observer.observe(element);
    reducedMotion.addEventListener("change", handleMotionChange);
    return () => {
      stop();
      reducedMotion.removeEventListener("change", handleMotionChange);
    };
  }, [entryKey]);

  return (
    <div
      ref={elementRef}
      className={className}
      role={role}
    >
      {children}
    </div>
  );
}
