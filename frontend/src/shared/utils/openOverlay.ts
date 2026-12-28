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

/** Takes a control off the page while one of the same surfaces is open: its place stays, and focus can return to it. */
export const HIDDEN_BEHIND_OVERLAY_CLASS =
  '[body:has([role="dialog"][data-state="open"],[role="menu"][data-state="open"])_&]:invisible';
