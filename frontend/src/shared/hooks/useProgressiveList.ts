import { startTransition, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";
import { useWhenIdle } from "@/shared/hooks/useWhenIdle";

/**
 * A reader within four screens of the end of the mounted cards gets the next batch at once:
 * the time a slow phone needs to draw it while the page is flicked down to it.
 */
const NEAR_END_SCREENS = 4;
/** What that batch fills at least: on a wide window, where many cards stand in a row, a plain batch is half a screen. */
const NEAR_END_STEP_SCREENS = 2;
/** The longest the rest waits for an idle moment. */
const IDLE_TIMEOUT_MS = 1000;

/**
 * Draws a long list's first batch, then mounts the rest on its own, never waiting for
 * the reader to scroll: a scroll at speed, or a jump to the end, meets cards.
 *
 * `loadMoreRef` marks the loading cards that close the list until all of it is mounted,
 * a child of the list's own element.
 * Key them by `visibleItems.length`: each step gets new ones, where the browser would
 * otherwise count the old ones' move down the page as a layout shift.
 *
 * `resetKey` names the query the reader asked for (search, filters, sort). The list
 * returns to its first batch only when that changes: data arriving in the background
 * (a refetch, stats, an event ending) keeps every card already mounted, so the page
 * never shrinks under the reader and remounted cards never replay their entrance.
 * Without a key, any change to the result ids resets, as a plain filter would want.
 */
export function useProgressiveList<T extends { id: number }>(items: T[], batchSize: number, resetKey?: string) {
  const resultKey = useMemo(
    () => resetKey ?? items.map(item => item.id).join(","),
    [items, resetKey],
  );
  const [mounted, setMounted] = useState({ resultKey, count: batchSize });
  // Reset before children mount so a filter edit never renders the old expanded list.
  if (mounted.resultKey !== resultKey) setMounted({ resultKey, count: batchSize });
  const visibleCount = mounted.count;
  const hasMore = visibleCount < items.length;

  const mountUpTo = useCallback((count: number) => {
    // A list mounted whole stays whole: an item that joins it later is simply there.
    const target = count < items.length ? count : Infinity;
    setMounted(now => ({ resultKey, count: now.resultKey === resultKey ? Math.max(now.count, target) : target }));
  }, [items.length, resultKey]);

  // From the first idle moment on, step after step. As transitions, they give way to a press or a
  // keystroke. Each doubles the list: every step makes the browser restyle all the cards already
  // there, so a few large ones fill it on a phone in a third of the time many small ones take.
  const idle = useWhenIdle(hasMore, IDLE_TIMEOUT_MS);
  useEffect(() => {
    if (idle && hasMore) startTransition(() => mountUpTo(visibleCount * 2));
  }, [idle, hasMore, visibleCount, mountUpTo]);

  // For a reader near the end, at once. Only `flushSync` interrupts a transition: React would finish
  // the step above before any other update, and a page that keeps scrolling can drag that out past a
  // second. No more than a batch or two screens, so that no step holds up the page for long.
  const loadMoreRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const loadingCards = loadMoreRef.current;
    const list = loadingCards?.parentElement;
    if (!hasMore || !loadingCards || !list) return;
    const mountNext = () => {
      const mountedHeight = loadingCards.getBoundingClientRect().top - list.getBoundingClientRect().top;
      const cardsPerScreen = visibleCount * window.innerHeight / mountedHeight;
      flushSync(() => mountUpTo(visibleCount + Math.max(batchSize, Math.ceil(NEAR_END_STEP_SCREENS * cardsPerScreen))));
    };
    // Measured against the main scroll root: the window's margin cannot see past it.
    // Observing again after each step re-checks loading cards still in range.
    const scroller = loadingCards.closest(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
    const observer = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) mountNext();
    }, { root: scroller, rootMargin: `${NEAR_END_SCREENS * 100}%` });
    observer.observe(loadingCards);
    // In a fast scroll the observer once told of it 1.6 s late, with the loading cards long on
    // screen (2027-01-01), so each scroll looks for itself.
    const onScroll = () => {
      const { bottom, height } = scroller!.getBoundingClientRect();
      if (loadingCards.getBoundingClientRect().top < bottom + NEAR_END_SCREENS * height) mountNext();
    };
    scroller?.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      observer.disconnect();
      scroller?.removeEventListener("scroll", onScroll);
    };
  }, [hasMore, visibleCount, batchSize, mountUpTo]);

  const visibleItems = useMemo(() => items.slice(0, visibleCount), [items, visibleCount]);
  return { visibleItems, visibleCount, hasMore, loadMoreRef };
}
