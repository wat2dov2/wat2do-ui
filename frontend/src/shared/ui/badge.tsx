import * as React from "react"
import { cva, type VariantProps } from "class-variance-authority"
import { Slot } from "@radix-ui/react-slot"

import { cn } from "@/shared/lib/utils"
import { Skeleton } from "@/shared/ui/skeleton"

// A badge that is a link or button shows focus the way Button does: for the keyboard, never after a tap or click.
const badgeVariants = cva(
  "inline-flex w-fit max-w-full items-center gap-1 border outline-none [&_svg]:shrink-0 [&_svg:not([class*='size-'])]:size-3 focus-visible:border-ring focus-visible:ring-ring/50 focus-visible:ring-[3px]",
  {
    variants: {
      variant: {
        default:
          "border-transparent bg-primary text-primary-foreground hover:bg-primary-hover",
        secondary:
          "border-transparent bg-secondary text-secondary-foreground hover:bg-secondary-hover",
        destructive:
          "border-transparent bg-destructive text-destructive-foreground hover:bg-destructive-hover",
        success:
          "border-success/40 bg-success/10 text-foreground",
        warning:
          "border-warning/40 bg-warning/10 text-foreground",
        muted:
          "border-border bg-muted text-muted-foreground",
        plain:
          "border-0 bg-transparent text-foreground",
        outline:
          "border-border text-foreground",
        live:
          "border-0 bg-destructive text-destructive-foreground uppercase hover:bg-destructive-hover animate-pulse-live",
        soon:
          "border-0 bg-warning text-warning-foreground",
        new:
          "border-badge-new bg-badge-new",
        updated:
          "border-badge-updated bg-badge-updated",
        going:
          "border-badge-going bg-badge-going text-badge-going-foreground",
        featured:
          "border-badge-featured bg-badge-featured text-badge-featured-foreground",
        starts:
          "border-badge-starts bg-badge-starts text-badge-starts-foreground",
        // Tinted badges carry one meaning each, in the hue the product uses for it (decorative-tokens.css).
        "tint-free": "border-transparent bg-tint-free text-tint-free-foreground",
        "tint-new": "border-transparent bg-tint-new text-tint-new-foreground",
        "tint-time": "border-transparent bg-tint-time text-tint-time-foreground",
        category:
          "border-transparent gap-1.5 leading-none",
      },
      size: {
        inline: "m-0 p-0 pr-1 rounded-md text-[11px] font-bold",
        sm: "px-1.5 py-px text-[9px] font-medium rounded-lg",
        md: "px-2 py-0.5 text-[11px] font-bold rounded-xl",
        lg: "px-2.5 py-1 text-xs font-bold rounded-xl",
        // Large type in a box no taller than a line of card text, so badges stacked beside text lines never outgrow them.
        stacked: "h-4.5 px-2.5 text-xs font-bold leading-none rounded-xl",
        xl: "px-3 py-1.5 text-sm font-bold rounded-xl",
        // Large on display surfaces such as the landing hero, compact on phones.
        display: "px-2.5 py-1 text-xs font-bold rounded-xl sm:px-3 sm:py-1 sm:text-sm",
        // A number on a control's corner, such as unread notifications on the bell.
        count: "h-4 min-w-4 justify-center px-1 text-[10px] font-bold leading-none rounded-full",
        // An icon with no words, such as the featured star on an event's picture.
        icon: "px-1.5 py-[3px] rounded-xl",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "md",
    },
  }
)

interface BadgeProps
  extends React.HTMLAttributes<HTMLDivElement>,
    VariantProps<typeof badgeVariants> {
  asChild?: boolean
}

const Badge = React.forwardRef<
  HTMLDivElement,
  BadgeProps
>(({ className, variant, size, asChild = false, style, ...props }, ref) => {
  const Comp = asChild ? Slot : "div"
  return (
    <Comp
      ref={ref}
      className={cn(badgeVariants({ variant, size }), className)}
      style={(variant === "new" || variant === "soon" || variant === "updated") ? { color: "var(--color-white)", ...style } : style}
      {...props}
    />
  )
})
Badge.displayName = "Badge"

/** A badge that has not loaded yet: an unseen badge inside, so the placeholder takes exactly its box. */
function BadgeSkeleton({ className, ...props }: React.HTMLAttributes<HTMLDivElement>) {
  return (
    <Skeleton className={cn("flex rounded-xl", className)} {...props}>
      <Badge variant="muted" className="invisible">{"\u00a0"}</Badge>
    </Skeleton>
  )
}

export { Badge, BadgeSkeleton }
