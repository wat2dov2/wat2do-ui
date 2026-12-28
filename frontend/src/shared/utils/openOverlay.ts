/**
 * Whether a modal surface is currently open. Radix and vaul both mark their
 * open dialogs, drawers, and menus with `data-state="open"`.
 */
export function hasOpenOverlay(): boolean {
  return Boolean(
    document.querySelector(
      '[role="dialog"][data-state="open"], [role="menu"][data-state="open"]',
    ),
  );
}
