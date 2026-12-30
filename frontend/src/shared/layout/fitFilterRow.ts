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
    row.style.maxWidth = `${Math.ceil(Math.max(first.right, last.right) - Math.min(first.left, last.left))}px`;
  }
  return wrapped;
}

/**
 * Runs right after the row in the server's HTML, before the first paint: only
 * the browser knows which controls fit, and without this More filters was drawn
 * at the row's far end, then jumped beside the last control once the page woke up.
 */
export const fitFilterRowInitScript = `
(function() {
  var fit = ${fitFilterRow.toString()};
  var row = document.currentScript.previousElementSibling.querySelector('[data-slot="filter-bar-row"]');
  fit(row);
  if (document.fonts) document.fonts.ready.then(function() { fit(row); });
})();
`;
