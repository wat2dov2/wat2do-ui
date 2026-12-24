import { createContext, useContext, useSyncExternalStore } from "react";

/** Reads the time, in epoch milliseconds. */
type Clock = () => number;

/** The time the server drew the page at, as a clock that never moves. The app's providers set it. */
export const ServerClockContext = createContext<Clock>(Date.now);

const subscribeToNothing = () => () => {};
const browserClock = (): Clock => Date.now;

/**
 * The clock everything on a page is drawn by. A page's HTML is cached, so a
 * browser can hydrate it hours after the server drew it: until it has, this
 * stands at the server's time, so both draw the same words, and from then on it
 * is the browser's own. Read by the browser's clock instead, an event that
 * started in between hydrates as other words, and React redraws the page
 * (error #418).
 */
export function usePageClock(): Clock {
  const serverClock = useContext(ServerClockContext);
  return useSyncExternalStore(subscribeToNothing, browserClock, () => serverClock);
}
