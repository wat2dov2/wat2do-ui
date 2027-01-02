import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";

/** This near its end a chat counts as being there, and follows what is written. */
const END_PX = 48;
/** Earlier messages are asked for while there is still this much to scroll up through. */
const AHEAD = "800px 0px 0px 0px";
/** What the first message not seen yet leaves above it, so that the one before it says where it stands. */
const UNSEEN_TOP_PX = 72;

interface ChatScrollOptions {
  /** The first message held, which changes when earlier ones come in above it. */
  firstId: string | undefined;
  /** The last message, which changes when one is written. */
  lastId: string | undefined;
  /** It is the reader's own, just written: wherever they were, they want to see it. */
  lastIsOwn: boolean;
  /** The first message by somebody else that the reader has not seen. */
  unseenId: string | undefined;
  onNearStart: (() => void) | null;
}

/**
 * Keeps a chat where its reader is. At its end it stays at its end, also while
 * a keyboard opens or a text box grows, until more has come than fits: then it
 * waits at the first message not seen. Further up nothing that comes, changes
 * or goes moves what is being read.
 */
export function useChatScroll({ firstId, lastId, lastIsOwn, unseenId, onNearStart }: ChatScrollOptions) {
  const scroller = useRef<HTMLDivElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const start = useRef<HTMLDivElement>(null);
  // Not before it is known: what stands at the end counts as seen.
  const [atEnd, setAtEnd] = useState(false);
  const follows = useRef(true);
  /** How tall everything and the part of it on screen were, and where the first message on screen stood. */
  const held = useRef({ height: 0, shown: 0, lastId, top: null as { id: string; at: number } | null });

  const rowOf = (id: string) => scroller.current?.querySelector<HTMLElement>(`[data-message="${CSS.escape(id)}"]`);

  const measure = useCallback(() => {
    const box = scroller.current;
    if (!box || !content.current) return;
    held.current.height = content.current.offsetHeight;
    held.current.shown = box.clientHeight;
    const top = follows.current
      ? undefined
      : [...box.querySelectorAll<HTMLElement>("[data-message]")].find((row) => row.offsetTop + row.offsetHeight > box.scrollTop);
    held.current.top = top ? { id: top.dataset.message!, at: top.offsetTop } : null;
  }, []);

  const goToEnd = useCallback((behavior: ScrollBehavior = "instant") => {
    scroller.current?.scrollTo({ top: scroller.current.scrollHeight, behavior });
  }, []);

  /** Moves along with the message on top, by as much as what is above it grew or shrank. */
  const keepPlace = useCallback(() => {
    const { top } = held.current;
    const row = top && rowOf(top.id);
    if (top && row && row.offsetTop !== top.at) scroller.current!.scrollTop += row.offsetTop - top.at;
  }, []);

  /**
   * After a scroll or a change of size. A phone's keyboard can take its room in
   * the same frame as an earlier scroll is told of, so the sizes come first: who
   * was at the end is taken along, and only then it counts where they are.
   */
  const settle = useCallback(() => {
    const box = scroller.current;
    if (!box || !content.current) return;
    if (box.clientHeight !== held.current.shown || content.current.offsetHeight !== held.current.height) {
      if (follows.current) goToEnd();
      else keepPlace();
    }
    follows.current = content.current.offsetHeight - box.scrollTop - box.clientHeight < END_PX;
    setAtEnd(follows.current);
    measure();
  }, [goToEnd, keepPlace, measure]);

  // Where it opens: at the first message not seen yet, else at the newest.
  useLayoutEffect(() => {
    const box = scroller.current;
    const unread = box?.querySelector<HTMLElement>("[data-slot=chat-unread-line]");
    if (box && unread) box.scrollTop = unread.offsetTop - UNSEEN_TOP_PX;
    else goToEnd();
    measure();
    settle();
    // Only as it opens.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useLayoutEffect(() => {
    const box = scroller.current;
    if (!box || !content.current) return;
    const isNew = held.current.lastId !== lastId;
    held.current.lastId = lastId;
    if (isNew && lastIsOwn) follows.current = true;
    if (!isNew || !follows.current) return settle();
    const grown = content.current.offsetHeight - held.current.height;
    goToEnd();
    const unseen = lastIsOwn || !unseenId ? null : rowOf(unseenId);
    if (unseen && unseen.offsetTop - UNSEEN_TOP_PX < box.scrollTop) {
      box.scrollTop = unseen.offsetTop - UNSEEN_TOP_PX;
      follows.current = false;
    } else if (grown > 0 && grown < box.clientHeight && !window.matchMedia("(prefers-reduced-motion: reduce)").matches) {
      // The new line pushes the others up instead of their jumping there.
      content.current.animate([{ transform: `translateY(${grown}px)` }, { transform: "none" }], { duration: 200, easing: "cubic-bezier(0.22, 1, 0.36, 1)" });
    }
    measure();
    settle();
  }, [firstId, lastId, lastIsOwn, unseenId, goToEnd, measure, settle]);

  useEffect(() => {
    const box = scroller.current;
    if (!box || !content.current) return;
    const sizes = new ResizeObserver(settle);
    sizes.observe(box);
    sizes.observe(content.current);
    return () => sizes.disconnect();
  }, [settle]);

  useEffect(() => {
    if (!onNearStart || !start.current) return;
    const near = new IntersectionObserver(([entry]) => {
      if (entry?.isIntersecting) onNearStart();
    }, { root: scroller.current, rootMargin: AHEAD });
    near.observe(start.current);
    return () => near.disconnect();
  }, [onNearStart]);

  return { scroller, content, start, atEnd, goToEnd, onScroll: settle };
}
