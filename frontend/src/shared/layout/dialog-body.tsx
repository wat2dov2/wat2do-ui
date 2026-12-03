import * as React from "react"

import { cn } from "@/shared/lib/utils"

type DialogBodyProps = React.ComponentProps<"div">

/**
 * Scroll owner for height-capped dialogs.
 *
 * A DialogContent holding a DialogBody becomes a column capped to the screen.
 * DialogBody shrinks inside it and keeps scrolling within the overlay instead of
 * chaining to the page.
 *
 * The scroll area runs to the surface's side edges (`--dialog-padding`), and
 * its 1rem top and bottom padding sits over the dialog's gap, so text keeps the
 * same spacing from the header and footer at rest. That padding is masked to
 * transparent: text scrolling under the header or footer fades out instead of
 * being cut mid-line, and nothing fades while it is at rest.
 */
function DialogBody({ className, ...props }: DialogBodyProps) {
  return (
    <div
      data-slot="dialog-body"
      className={cn(
        "-mx-(--dialog-padding) -my-4 min-h-0 flex-auto overflow-y-auto overscroll-contain px-(--dialog-padding) py-4",
        "[mask-image:linear-gradient(to_bottom,transparent,#000_--spacing(4),#000_calc(100%-(--spacing(4))),transparent)]",
        className
      )}
      {...props}
    />
  )
}

export { DialogBody }
export type { DialogBodyProps }
