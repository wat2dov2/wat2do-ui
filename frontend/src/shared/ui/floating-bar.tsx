import type { ReactNode } from "react";
import { createPortal } from "react-dom";

import { cn } from "@/shared/lib/utils";
import { useDrawerPortalContainer } from "@/shared/ui/drawer-portal-context";
import { Item } from "@/shared/ui/item";

interface FloatingBarProps extends Omit<React.ComponentProps<"div">, "children"> {
  /** The bar's own content: an `ItemContent` and its `ItemActions`. */
  children: ReactNode;
  "data-testid"?: string;
  /**
   * Whether it holds room at the end of the content (the default). The events
   * page's saved-filters prompt does not: it is a passing offer, and the room
   * showed as an empty band under the map and the list (Tony, 2026-12-08).
   */
  reserveSpace?: boolean;
  /**
   * A small card on every screen: the words centred on top, the buttons centred
   * under them, only as wide as it needs (the saved-filters prompt, Tony 2026-12-08).
   */
  compact?: boolean;
}

/**
 * A bar that floats near the bottom edge and slides up when it appears (the
 * Save changes bar, the saved-filters prompt). On a page it floats over the
 * window, above the phone's home indicator and clear of the back-to-top
 * corner, under dialogs and sheets; inside a drawer it floats over the drawer.
 * Where it is placed, it holds room at the end of the content, so nothing
 * last hides under it, unless `reserveSpace` is false.
 */
export function FloatingBar({ children, className, "data-testid": testId, reserveSpace = true, compact = false, ...props }: FloatingBarProps) {
  const drawer = useDrawerPortalContainer();

  const bar = (
    <div
      data-slot="floating-bar"
      className={cn(
        "pointer-events-none inset-x-0 z-40 flex justify-center",
        "bottom-[calc(--spacing(4)+env(safe-area-inset-bottom))]",
        drawer
          ? "absolute px-4"
          : // The window's back-to-top button sits in the bottom-right corner.
            "fixed pr-16 pl-4 sm:px-16",
      )}
    >
      <Item
        variant="outline"
        size="sm"
        className={cn(
          // A compact bar is only as wide as its words and buttons.
          compact ? "pointer-events-auto w-auto min-w-64 max-w-full bg-surface-elevated shadow-sm" : "pointer-events-auto w-full max-w-xl bg-surface-elevated shadow-sm",
          // On a phone the words take the whole width and the buttons sit under them, at the end,
          // unless the bar is compact: then everything stays on one short row.
          compact
            ? "w-auto flex-wrap justify-center gap-2 py-2.5 text-center *:data-[slot=item-content]:basis-full *:data-[slot=item-content]:items-center *:data-[slot=item-actions]:mx-auto"
            : "max-sm:has-data-[slot=item-actions]:*:data-[slot=item-content]:basis-full max-sm:*:data-[slot=item-actions]:ml-auto",
          "animate-in fade-in-0 slide-in-from-bottom-4 duration-(--motion-slow)",
          className,
        )}
        data-testid={testId}
        {...props}
      >
        {children}
      </Item>
    </div>
  );

  return (
    <>
      {reserveSpace ? <div aria-hidden="true" data-slot="floating-bar-space" className="h-24 shrink-0" /> : null}
      {drawer ? createPortal(bar, drawer) : bar}
    </>
  );
}
