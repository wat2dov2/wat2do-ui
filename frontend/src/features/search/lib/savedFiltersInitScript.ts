import { STORAGE_KEYS } from "@/shared/constants/storageKeys";

/** `<html>` holds this attribute while the page may still swap to a saved set. */
export const SAVED_FILTERS_PENDING_ATTRIBUTE = "data-saved-filters";
/** The longest the results wait for a saved set before they show anyway. */
const SAVED_FILTERS_WAIT_MS = 4000;

/**
 * Runs where the events page's HTML starts, before its results paint. When this
 * device holds a saved set for the school, or a signed-in reader's account may
 * hold one this device has not seen yet, it marks `<html>` so the server's
 * results (the unfiltered first screen, which the CDN shares with everyone) stay
 * hidden until the page has applied the set, instead of flashing first.
 */
export function savedFiltersInitScript(school: string): string {
  return `(function() {
  try {
    var root = document.documentElement;
    var all = JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEYS.SAVED_EVENT_FILTERS)}) || "{}") || {};
    var record = all[${JSON.stringify(school)}];
    var signedIn = Boolean(JSON.parse(localStorage.getItem(${JSON.stringify(STORAGE_KEYS.USER_EMAIL)}) || "null"));
    if ((record && record.filters) || (!record && signedIn)) {
      root.setAttribute(${JSON.stringify(SAVED_FILTERS_PENDING_ATTRIBUTE)}, "pending");
      setTimeout(function() { root.removeAttribute(${JSON.stringify(SAVED_FILTERS_PENDING_ATTRIBUTE)}); }, ${SAVED_FILTERS_WAIT_MS});
    }
  } catch (error) {}
})();`;
}

/** Hides what a saved set may still change (the server's results) while `<html>` is marked. */
export const SAVED_FILTERS_PENDING_HIDDEN = "in-data-[saved-filters=pending]:invisible";
