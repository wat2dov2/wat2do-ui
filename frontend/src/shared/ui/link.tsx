"use client"

import NextLink from "next/link"
import { cva, type VariantProps } from "class-variance-authority"
import type { ComponentProps, ReactNode } from "react"

import { createAdaptivePressHandlers } from "@/shared/hooks/useMouseDownPress"
import { cn } from "@/shared/lib/utils"

const linkVariants = cva("transition-colors", {
  variants: {
    variant: {
      navigation: "text-inherit",
      default: "text-primary underline-offset-4 hover:underline",
      /** Quiet secondary links, such as the site footer's, that brighten on hover. */
      subtle: "text-sm text-muted-foreground transition-colors hover:text-foreground",
      muted:
        "text-muted-foreground underline-offset-4 hover:text-foreground hover:underline",
      announcement:
        "font-semibold text-foreground underline underline-offset-4 hover:text-primary",
    },
  },
  defaultVariants: {
    variant: "default",
  },
})

type LinkProps = ComponentProps<typeof NextLink> &
  VariantProps<typeof linkVariants>

function Link({ className, variant, onClick, onMouseDown, ...props }: LinkProps) {
  const handlers = createAdaptivePressHandlers({
    nativeActivation: true,
    onClick: onClick ? event => onClick(event as React.MouseEvent<HTMLAnchorElement>) : undefined,
    onMouseDown: onMouseDown ? event => onMouseDown(event as React.MouseEvent<HTMLAnchorElement>) : undefined,
  })
  return (
    <NextLink
      data-slot="link"
      className={cn(linkVariants({ variant, className }))}
      {...props}
      {...handlers}
    />
  )
}

type IconLinkProps = LinkProps & {
  /** The icon before the label, sized and muted here. */
  icon: ReactNode
}

/**
 * A link led by an icon, such as a club's website or Instagram handle. It
 * stays on one line and never runs past its row: a label too long for the
 * space left ends in an ellipsis.
 */
function IconLink({ icon, children, className, ...props }: IconLinkProps) {
  return (
    <Link
      data-slot="icon-link"
      className={cn("flex min-w-0 max-w-full items-center gap-2 text-sm [&_svg]:size-4 [&_svg]:shrink-0 [&_svg]:text-muted-foreground", className)}
      {...props}
    >
      {icon}
      <span dir="auto" className="min-w-0 truncate">{children}</span>
    </Link>
  )
}

export { IconLink, Link }
export type { IconLinkProps, LinkProps }
