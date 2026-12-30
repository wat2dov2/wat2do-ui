import {
  forwardRef,
  type ComponentPropsWithoutRef,
} from "react";

import { cn } from "@/shared/lib/utils";

/** How far before the row's end its content starts to fade. */
const FADE_LENGTH = "6rem";
const FADE_MASK = `linear-gradient(var(--scroll-fade-direction), #000 0%, #000 calc(100% - ${FADE_LENGTH}), transparent 100%)`;

interface HorizontalScrollFadeProps extends ComponentPropsWithoutRef<"div"> {
  visible: boolean;
}

/**
 * Fades overflowing scroll content to transparency at the row's end (the
 * right, or the left in a right-to-left language).
 *
 * The mask removes only the scroll content, so the real page backdrop remains
 * visible beneath it instead of being approximated by a solid-color overlay.
 */
export const HorizontalScrollFade = forwardRef<
  HTMLDivElement,
  HorizontalScrollFadeProps
>(({ visible, className, style, ...props }, ref) => {
  const mask = visible ? FADE_MASK : undefined;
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
