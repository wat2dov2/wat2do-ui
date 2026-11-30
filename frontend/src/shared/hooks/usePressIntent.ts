"use client";

import { useCallback, useRef, type PointerEvent as ReactPointerEvent } from "react";

/** A touch that is still down after this long is a press, not the start of a scroll. */
const TOUCH_PRESS_DELAY_MS = 50;
/** A finger that moves this far is scrolling, so nothing is pressed. */
const TOUCH_MOVE_TOLERANCE_PX = 8;

/**
 * Calls `onPress` when a press on the element starts rather than when it ends.
 *
 * A tap or click acts on release, 100 to 300 ms after the finger or button went
 * down, so work started from the press (fetching what the press will open) hides
 * most of the wait for the server. A mouse press calls it at once; a touch waits
 * a moment so a scroll that starts on the element calls nothing. A press that
 * `belongsElsewhere` (a control inside the element with its own destination) is
 * left to that control.
 */
export function usePressIntent(
  onPress: () => void,
  belongsElsewhere?: (event: ReactPointerEvent<HTMLElement>) => boolean,
) {
  const touch = useRef<{ timer: number; x: number; y: number } | null>(null);

  const cancelTouch = useCallback(() => {
    if (touch.current) window.clearTimeout(touch.current.timer);
    touch.current = null;
  }, []);

  const onPointerDown = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      if (belongsElsewhere?.(event)) return;
      if (event.pointerType !== "touch") {
        onPress();
        return;
      }
      cancelTouch();
      touch.current = {
        timer: window.setTimeout(() => {
          touch.current = null;
          onPress();
        }, TOUCH_PRESS_DELAY_MS),
        x: event.clientX,
        y: event.clientY,
      };
    },
    [belongsElsewhere, cancelTouch, onPress],
  );

  const onPointerMove = useCallback(
    (event: ReactPointerEvent<HTMLElement>) => {
      const start = touch.current;
      if (!start) return;
      if (Math.hypot(event.clientX - start.x, event.clientY - start.y) > TOUCH_MOVE_TOLERANCE_PX) cancelTouch();
    },
    [cancelTouch],
  );

  const onPointerUp = useCallback(() => {
    // A tap shorter than the delay is still a tap: act now, ahead of the click.
    if (touch.current) {
      cancelTouch();
      onPress();
    }
  }, [cancelTouch, onPress]);

  return { onPointerDown, onPointerMove, onPointerUp, onPointerCancel: cancelTouch };
}
