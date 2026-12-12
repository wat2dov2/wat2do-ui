import * as React from "react"

import { cn } from "@/shared/lib/utils"

type PageSplitProps = React.ComponentProps<"div"> & {
  /** What stays in view beside the content while it scrolls. */
  aside: React.ReactNode
}

/**
 * A page split in halves, for windows wide enough to hold both: the content
 * scrolls in the start half while `aside` stays in view in the end half, as
 * tall as the page's scroller (the window below the navigation) and out to
 * the window's edge, past PageFrame's gutter.
 */
function PageSplit({ aside, className, children, ...props }: PageSplitProps) {
  return (
    // PageFrame's 1rem gutter on each side: the aside reaches over the end one, the content keeps the start one
    // and a matching gap before the aside, so each takes half the window.
    <div data-slot="page-split" className={cn("grid grid-cols-2", className)} {...props}>
      {/* Clipped sideways, so what paints past the content (a listing header's full-width backdrop) never covers the aside. */}
      <div data-slot="page-split-content" className="min-w-0 overflow-x-clip pe-4">
        {children}
      </div>
      <div data-slot="page-split-aside" className="sticky top-0 -me-4 h-[calc(100dvh-var(--page-scroller-top))] self-start">
        {aside}
      </div>
    </div>
  )
}

export { PageSplit }
export type { PageSplitProps }
