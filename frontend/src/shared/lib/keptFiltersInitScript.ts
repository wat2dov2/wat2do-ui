/** `<html>` holds this attribute while a list page may still put back the filters its reader left. */
export const KEPT_FILTERS_PENDING_ATTRIBUTE = "data-kept-filters";
/** The longest a page's results wait for its kept filters before they show anyway. */
const KEPT_FILTERS_WAIT_MS = 4000;

/**
 * Runs where a list page's HTML starts, before its results paint. The server
 * draws every list unfiltered (the CDN shares it with everyone), so when this
 * browser kept the reader's search or filters for the page's school, it marks
 * `<html>` and the listing header keeps the results (and their count) hidden
 * until the page has put them back (keptFilters), instead of flashing the
 * unfiltered list first. A copy is kept only while it differs from the page's
 * defaults, so finding one is enough.
 */
export function keptFiltersInitScript(storageKey: string, school: string): string {
  return `(function() {
  try {
    var kept = JSON.parse(localStorage.getItem(${JSON.stringify(storageKey)}) || "null");
    if (!kept || typeof kept !== "object" || !kept[${JSON.stringify(school)}]) return;
    var root = document.documentElement;
    root.setAttribute(${JSON.stringify(KEPT_FILTERS_PENDING_ATTRIBUTE)}, "pending");
    setTimeout(function() { root.removeAttribute(${JSON.stringify(KEPT_FILTERS_PENDING_ATTRIBUTE)}); }, ${KEPT_FILTERS_WAIT_MS});
  } catch (error) {}
})();`;
}

/** Hides what kept filters may still change (the server's unfiltered count) while `<html>` is marked. */
export const KEPT_FILTERS_PENDING_HIDDEN = "in-data-[kept-filters=pending]:invisible";
/** On a listing header: hides everything after it (the server's unfiltered results) while `<html>` is marked. */
export const KEPT_FILTERS_PENDING_HIDES_RESULTS = "in-data-[kept-filters=pending]:[&~*]:invisible";
