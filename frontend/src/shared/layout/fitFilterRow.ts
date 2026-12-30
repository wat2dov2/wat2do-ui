/** Each control of the row, in its own box. */
export const FILTER_ROW_CONTROL_SLOT = "filter-bar-control";

/**
 * Ends a filter row right after the last control its width has room for, so what
 * follows it stands beside that control, and tells how many stand on that line;
 * the rest wrap onto lines the row clips. It also runs as text in the server's
 * page (below), so it uses nothing from outside itself.
 */
export function fitFilterRow(row: HTMLElement): number {
  row.style.maxWidth = "";
  const controls = Array.from(row.children).filter((child): child is HTMLElement => child.hasAttribute("data-slot"));
  const wrapped = controls.findIndex((control) => control.offsetTop >= row.clientHeight);
  if (wrapped < 0) return controls.length;
  if (wrapped > 0) {
    const first = controls[0].getBoundingClientRect(), last = controls[wrapped - 1].getBoundingClientRect();
    const roomForShadow = parseFloat(getComputedStyle(row).paddingInlineEnd);
    row.style.maxWidth = `${Math.ceil(Math.max(first.right, last.right) - Math.min(first.left, last.left) + roomForShadow)}px`;
  }
  return wrapped;
}

/**
 * Runs in the server's HTML until the page wakes up: only the browser knows
 * which controls fit, and without this More filters was drawn at the row's far
 * end, then jumped beside the last control. The row may still be hidden while
 * the page streams in, so it is fitted when it first has a size, which is before
 * it is painted, and again when the site's font arrives.
 */
export const fitFilterRowInitScript = `
(function() {
  var fit = ${fitFilterRow.toString()};
  var bar = document.currentScript.parentElement, row = bar.querySelector('[data-slot="filter-bar-row"]');
  var observer = new ResizeObserver(function() {
    if (bar.getAttribute("aria-busy") === "false") observer.disconnect();
    else fit(row);
  });
  [bar].concat(Array.from(row.children)).forEach(function(element) { observer.observe(element); });
})();
`;
