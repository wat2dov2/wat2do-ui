import { useEffect, useRef, type MouseEvent, type PointerEvent, type TouchEvent } from "react";

const HOLD_MS = 400;
/** A finger that moves further than this scrolls. */
const STILL_PX = 10;

/** A finger held on something, as phones open the menu of a message. A mouse never does: it has a button for that. */
export function useLongPress(onLongPress: () => void) {
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  const from = useRef({ x: 0, y: 0 });
  const held = useRef(false);

  const stop = () => clearTimeout(timer.current);
  useEffect(() => stop, []);

  return {
    onPointerDown: (event: PointerEvent) => {
      held.current = false;
      if (event.pointerType === "mouse") return;
      from.current = { x: event.clientX, y: event.clientY };
      stop();
      timer.current = setTimeout(() => {
        held.current = true;
        onLongPress();
      }, HOLD_MS);
    },
    onPointerMove: (event: PointerEvent) => {
      if (Math.hypot(event.clientX - from.current.x, event.clientY - from.current.y) > STILL_PX) stop();
    },
    onPointerUp: stop,
    onPointerCancel: stop,
    // The same hold opens the browser's own menu.
    onContextMenu: (event: MouseEvent) => {
      if (held.current) event.preventDefault();
    },
    // Letting go is no tap: that would close the menu, or press a link under the finger.
    onTouchEnd: (event: TouchEvent) => {
      if (held.current) event.preventDefault();
    },
  };
}
