/**
 * Page Visits Store (Zustand)
 *
 * The page the visitor is on and the one they came to it from, in this tab,
 * as paths with their query (`/profile?tab=clubs`). AppNavigation records each
 * page as it opens, so a page's back link can return to where the visitor was.
 * A page opened directly (a shared link, a new tab, a reload) has none.
 */

import { create } from "zustand";

interface PageVisitsState {
  /** The page open now. */
  current: string | null;
  /** The page the visitor came to the current one from. */
  previous: string | null;
  /** Records the page that just opened; the same page again changes nothing. */
  visit: (location: string) => void;
}

export const usePageVisitsStore = create<PageVisitsState>((set) => ({
  current: null,
  previous: null,
  visit: (location) =>
    set((state) => (state.current === location ? state : { previous: state.current, current: location })),
}));
