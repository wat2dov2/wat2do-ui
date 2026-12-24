import {
  forwardRef,
  type ComponentPropsWithoutRef,
} from "react";

import { cn } from "@/shared/lib/utils";

/** How far before the row's end its content starts to fade. */
const FADE_LENGTH = "6rem";
/** A control over or right beside the row's end gets a short fade, so the content reads up to it. */
const COVERED_FADE_LENGTH = "2rem";

function fadeMask(coveredEnd: number | undefined): string {
  const end = coveredEnd ? `calc(100% - ${coveredEnd}px)` : "100%";
  const length = coveredEnd === undefined ? FADE_LENGTH : COVERED_FADE_LENGTH;
  return `linear-gradient(var(--scroll-fade-direction), #000 0%, #000 calc(${end} - ${length}), transparent ${end})`;
}

interface HorizontalScrollFadeProps extends ComponentPropsWithoutRef<"div"> {
  visible: boolean;
  /** Pixels of the row's end that a control pinned over it covers; the content fades out before them. 0: the control sits right beside it. */
  coveredEnd?: number;
}

/**
 * Fades overflowing scroll content to transparency at the row's end (the
 * right, or the left in a right-to-left language), or just before a control
 * pinned over that end, so the content scrolls under the control.
 *
 * The mask removes only the scroll content, so the real page backdrop remains
 * visible beneath it instead of being approximated by a solid-color overlay.
 */
export const HorizontalScrollFade = forwardRef<
  HTMLDivElement,
  HorizontalScrollFadeProps
>(({ visible, coveredEnd, className, style, ...props }, ref) => {
  const mask = visible ? fadeMask(coveredEnd) : undefined;
  return (
    <div
      ref={ref}
      data-scroll-fade={visible ? "visible" : "hidden"}
      className={cn("[--scroll-fade-direction:to_right] rtl:[--scroll-fade-direction:to_left]", className)}
      style={{
        ...style,
        maskImage: mask,
        maskRepeat: visible ? "no-repeat" : undefined,
        WebkitMaskImage: mask,
        WebkitMaskRepeat: visible ? "no-repeat" : undefined,
      }}
      {...props}
    />
  );
});

HorizontalScrollFade.displayName = "HorizontalScrollFade";
