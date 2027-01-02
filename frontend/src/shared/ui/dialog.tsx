import * as React from "react"
import * as DialogPrimitive from "@radix-ui/react-dialog"
import { XIcon } from "lucide-react"
import { useTranslation } from "react-i18next"

import { cn } from "@/shared/lib/utils"
import { overlayTitleClasses, type OverlayTitleSize } from "@/shared/ui/overlay-title"

function isNestedPortalTarget(target: EventTarget | null) {
  if (!(target instanceof HTMLElement)) return false
  return Boolean(
    target.closest("[data-slot='popover-content']") ||
      target.closest("[data-slot='popover-trigger']")
  )
}

function Dialog({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Root>) {
  return <DialogPrimitive.Root data-slot="dialog" {...props} />
}


function DialogPortal({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Portal>) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Close>) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

const dialogSizeClasses = {
  sm: "max-w-sm",
  md: "max-w-md",
  lg: "max-w-2xl",
  xl: "max-w-4xl",
  // A whole page at its own width (a `Container` of size lg), such as the club panel's preview of the club page.
  page: "max-w-6xl",
} as const

type DialogSize = keyof typeof dialogSizeClasses

const dialogVariantClasses = {
  // `--dialog-padding` is the surface's inset, shared with DialogBody so its
  // scroll area can run to the surface's edges. Phones get the drawer's 16px.
  surface: "bg-surface-elevated border border-border gap-4 rounded-xl p-(--dialog-padding) shadow-lg [--dialog-padding:--spacing(4)] sm:[--dialog-padding:--spacing(6)]",
  // The content is a card of its own (the sign-in card), which draws the surface;
  // a card taller than a short screen scrolls inside the dialog, without a bar beside it.
  card: "no-visible-scrollbar max-h-[calc(100dvh-2rem)] overflow-y-auto rounded-xl",
  // A tall panel along the window's end, such as an event's chat, with what it is about still there beside it. A phone
  // gives it all but a strip of the screen. Its content runs edge to edge and scrolls inside it.
  side: "inset-x-0 top-auto bottom-0 left-0 flex h-[calc(100dvh-env(safe-area-inset-top)-0.75rem)] w-full translate-x-0 translate-y-0 flex-col overflow-hidden rounded-t-[20px] bg-surface-elevated shadow-lg outline-none [--motion-enter-scale:1] motion-safe:data-[state=closed]:slide-out-to-bottom motion-safe:data-[state=open]:slide-in-from-bottom sm:inset-y-0 sm:start-auto sm:end-0 sm:h-dvh sm:w-[26rem] sm:rounded-none sm:rounded-s-[20px] motion-safe:sm:data-[state=closed]:slide-out-to-bottom-0 motion-safe:sm:data-[state=open]:slide-in-from-bottom-4",
  // Two halves edge to edge, each with an inset of its own: a picture on a stage, and what to do with it.
  split: "h-[min(40rem,calc(100dvh-2rem))] max-w-[55rem] grid-cols-2 grid-rows-[minmax(0,1fr)] overflow-hidden rounded-[26px] bg-surface",
} as const

type DialogVariant = keyof typeof dialogVariantClasses

const DialogOverlay = React.forwardRef<
  React.ElementRef<typeof DialogPrimitive.Overlay>,
  React.ComponentPropsWithoutRef<typeof DialogPrimitive.Overlay>
>(({ className, ...props }, ref) => (
  <DialogPrimitive.Overlay
    ref={ref}
    data-slot="dialog-overlay"
    className={cn(
      "data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-modal bg-black/50",
      className
    )}
    style={{ pointerEvents: "auto" }}
    onMouseDown={(e) => {
      // Don't close when clicking on pie menu
      const target = e.target as HTMLElement;
      if (isNestedPortalTarget(target)) {
        e.stopPropagation();
      }
    }}
    {...props}
  />
))
DialogOverlay.displayName = DialogPrimitive.Overlay.displayName

function DialogContent({
  className,
  children,
  showCloseButton = true,
  closesOnlyFromCloseButton = false,
  size,
  variant = "surface",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Content> & {
  showCloseButton?: boolean
  /** Only the close button closes it: a press outside and Escape do nothing. */
  closesOnlyFromCloseButton?: boolean
  size?: DialogSize
  variant?: DialogVariant
}) {
  const { t } = useTranslation()
  const closeButton = showCloseButton ? (
    <DialogPrimitive.Close
      data-slot="dialog-close"
      className="ring-offset-background focus:ring-ring hit-area absolute top-2 end-2 flex size-9 items-center justify-center rounded-xl opacity-70 transition-colors hover:bg-surface-hover hover:opacity-100 focus:ring-2 focus:ring-offset-2 focus:outline-hidden disabled:pointer-events-none sm:top-4 sm:right-4 [&_svg]:pointer-events-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-4"
    >
      <XIcon />
      <span className="sr-only">{t("common.close")}</span>
    </DialogPrimitive.Close>
  ) : null
  const contentChildren = props.asChild ? children : (
    <>
      {children}
      {closeButton}
    </>
  )

  return (
    <DialogPortal data-slot="dialog-portal">
      <DialogOverlay />
      <DialogPrimitive.Content
        data-slot="dialog-content"
        className={cn(
          // The 1rem gutter is the width, so a size (a max width) never removes it on a phone.
          "text-foreground data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed top-[50%] left-[50%] z-modal w-[calc(100%-2rem)] translate-x-[-50%] translate-y-[-50%] duration-100",
          dialogVariantClasses[variant],
          // A dialog holding a DialogBody never outgrows the screen: it becomes a
          // capped column and the body scrolls inside it.
          "grid has-[[data-slot=dialog-body]]:flex has-[[data-slot=dialog-body]]:max-h-[85dvh] has-[[data-slot=dialog-body]]:flex-col has-[[data-slot=dialog-body]]:overflow-hidden",
          // On a phone that tall dialog is a bottom sheet, like the drawers: full
          // width, anchored to the bottom edge, clear of the home indicator.
          "max-sm:has-[[data-slot=dialog-body]]:top-auto max-sm:has-[[data-slot=dialog-body]]:bottom-0 max-sm:has-[[data-slot=dialog-body]]:w-full max-sm:has-[[data-slot=dialog-body]]:max-w-none max-sm:has-[[data-slot=dialog-body]]:translate-y-0 max-sm:has-[[data-slot=dialog-body]]:origin-bottom max-sm:has-[[data-slot=dialog-body]]:rounded-b-none max-sm:has-[[data-slot=dialog-body]]:border-x-0 max-sm:has-[[data-slot=dialog-body]]:border-b-0 max-sm:has-[[data-slot=dialog-body]]:pb-[max(var(--dialog-padding),env(safe-area-inset-bottom))]",
          size && dialogSizeClasses[size],
          className
        )}
        onPointerDownOutside={(e) => {
          if (closesOnlyFromCloseButton || isNestedPortalTarget(e.target)) {
            e.preventDefault();
          }
        }}
        onInteractOutside={(e) => {
          if (closesOnlyFromCloseButton || isNestedPortalTarget(e.target)) {
            e.preventDefault();
          }
        }}
        onEscapeKeyDown={(e) => {
          if (closesOnlyFromCloseButton) {
            e.preventDefault();
          }
        }}
        onFocusOutside={(e) => {
          if (isNestedPortalTarget(e.target)) {
            e.preventDefault();
          }
        }}
        {...props}
      >
        {contentChildren}
      </DialogPrimitive.Content>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2 text-center sm:text-start", className)}
      {...props}
    />
  )
}

function DialogFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "flex flex-col-reverse gap-2 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    />
  )
}

function DialogTitle({
  className,
  size = "default",
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Title> & { size?: OverlayTitleSize }) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(overlayTitleClasses[size], className)}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: React.ComponentProps<typeof DialogPrimitive.Description>) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn("text-muted-foreground text-sm", className)}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
}
export type { DialogSize }
