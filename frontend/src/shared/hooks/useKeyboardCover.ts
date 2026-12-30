import { useSyncExternalStore } from "react";

function subscribe(listener: () => void) {
  const view = window.visualViewport;
  view?.addEventListener("resize", listener);
  view?.addEventListener("scroll", listener);
  return () => {
    view?.removeEventListener("resize", listener);
    view?.removeEventListener("scroll", listener);
  };
}

/** A page zoomed in by hand also shows only a part of itself, which is no keyboard. */
function keyboardCover(): number {
  const view = window.visualViewport;
  if (!view || view.scale > 1) return 0;
  return Math.max(0, Math.round(window.innerHeight - view.height - view.offsetTop));
}

/**
 * How many pixels of the window's bottom a phone's on-screen keyboard covers,
 * followed as it slides. A fixed box stays behind the keyboard unless it moves
 * up by this much: only the visible part of the window shrinks, not the window.
 */
export function useKeyboardCover(): number {
  return useSyncExternalStore(subscribe, keyboardCover, () => 0);
}
