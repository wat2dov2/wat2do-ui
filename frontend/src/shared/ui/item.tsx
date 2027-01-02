import * as React from "react"
import NextLink from "next/link"
import { cva, type VariantProps } from "class-variance-authority"
import { ChevronRight, ExternalLink } from "lucide-react"
import { Slot } from "radix-ui"

import { cn } from "@/shared/lib/utils"

const itemVariants = cva(
  "group/item relative flex flex-wrap items-center rounded-md border border-transparent text-sm transition-colors duration-100 outline-none focus-visible:border-ring focus-visible:ring-[3px] focus-visible:ring-ring/50 [a]:transition-colors [a]:hover:bg-surface-hover has-[[data-slot=item-link]]:hover:bg-surface-hover has-[[data-slot=item-link]:focus-visible]:ring-[3px] has-[[data-slot=item-link]:focus-visible]:ring-inset has-[[data-slot=item-link]:focus-visible]:ring-ring/50",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        outline: "border-border",
        muted: "bg-muted/50",
        // A row that stands on its own, not in an `ItemGroup`.
        card: "rounded-xl border-border",
      },
      size: {
        default: "gap-4 p-4",
        sm: "gap-2.5 px-4 py-3",
        xs: "gap-3 p-2",
      },
    },
    defaultVariants: {
      variant: "default",
      size: "default",
    },
  }
)

function Item({
  className,
  variant = "default",
  size = "default",
  asChild = false,
  ...props
}: React.ComponentProps<"div"> &
  VariantProps<typeof itemVariants> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "div"
  return (
    <Comp
      data-slot="item"
      data-variant={variant}
      data-size={size}
      className={cn(itemVariants({ variant, size, className }))}
      {...props}
    />
  )
}

/**
 * Rows that belong together (one list on a page) on a single bordered
 * surface, hairlines between them, instead of a box around every row.
 */
function ItemGroup({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-group"
      className={cn(
        "flex flex-col divide-y divide-border overflow-hidden rounded-xl border border-border bg-surface [&>[data-slot=item]]:rounded-none",
        className
      )}
      {...props}
    />
  )
}

const itemMediaVariants = cva(
  "flex shrink-0 items-center justify-center gap-2 group-has-[[data-slot=item-description]]/item:translate-y-0.5 group-has-[[data-slot=item-description]]/item:self-start [&_svg]:pointer-events-none",
  {
    variants: {
      variant: {
        default: "bg-transparent",
        icon: "size-8 rounded-sm border bg-muted [&_svg:not([class*='size-'])]:size-4",
        image:
          "size-10 overflow-hidden rounded-sm [&_img]:size-full [&_img]:object-cover",
      },
    },
    defaultVariants: {
      variant: "default",
    },
  }
)

function ItemMedia({
  className,
  variant = "default",
  ...props
}: React.ComponentProps<"div"> & VariantProps<typeof itemMediaVariants>) {
  return (
    <div
      data-slot="item-media"
      data-variant={variant}
      className={cn(itemMediaVariants({ variant, className }))}
      {...props}
    />
  )
}

function ItemContent({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-content"
      className={cn(
        "flex min-w-0 flex-1 flex-col gap-1 [&+[data-slot=item-content]]:flex-none",
        className
      )}
      {...props}
    />
  )
}

function ItemTitle({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-title"
      className={cn(
        "flex w-fit items-center gap-2 text-sm leading-snug font-medium",
        className
      )}
      {...props}
    />
  )
}

const itemDescriptionVariants = cva(
  "text-sm leading-normal font-normal text-muted-foreground [&>a]:underline [&>a]:underline-offset-4 [&>a:hover]:text-primary",
  {
    variants: {
      length: {
        // A two-line preview, as in lists and table cells.
        summary: "line-clamp-2 text-balance",
        // Every word, keeping the text's own line breaks; a long link wraps instead of overflowing.
        full: "whitespace-pre-line text-pretty break-words",
        // A few short facts, each starting a line of its own and never cut: a long one wraps.
        lines: "[&>span]:block [&>span]:wrap-anywhere",
      },
    },
    defaultVariants: {
      length: "summary",
    },
  }
)

/**
 * The row's own link or button, around its title: it stretches over the
 * whole row, so a click anywhere on the row opens it, while the row's other
 * controls (in `ItemActions`) stay above it and keep their own clicks.
 */
function ItemLink({
  className,
  asChild = false,
  ...props
}: React.ComponentProps<"button"> & { asChild?: boolean }) {
  const Comp = asChild ? Slot.Root : "button"
  return (
    <Comp
      data-slot="item-link"
      className={cn(
        "text-start outline-none after:absolute after:inset-0 after:content-['']",
        className
      )}
      {...props}
    />
  )
}

function ItemDescription({
  className,
  length,
  ...props
}: React.ComponentProps<"p"> & VariantProps<typeof itemDescriptionVariants>) {
  return (
    <p
      data-slot="item-description"
      className={cn(itemDescriptionVariants({ length, className }))}
      {...props}
    />
  )
}

function ItemActions({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-actions"
      className={cn("relative z-10 flex items-center gap-2", className)}
      {...props}
    />
  )
}

/** A picture over a row, inside its padding, so its corners are the row's own. */
function ItemCover({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-cover"
      className={cn("basis-full overflow-hidden rounded-md", className)}
      {...props}
    />
  )
}

/** What belongs to a row and needs its whole width, such as its button, which is a fingertip tall on a phone. */
function ItemFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="item-footer"
      className={cn("basis-full *:w-full max-sm:*:h-11", className)}
      {...props}
    />
  )
}

/** A few short steps in order, each numbered, under the row they belong to. */
function ItemSteps({ steps }: { steps: readonly string[] }) {
  return (
    <ol data-slot="item-steps" className="flex basis-full flex-col gap-2 px-1">
      {steps.map((step, index) => (
        <li key={step} className="flex gap-2.5">
          <span aria-hidden="true" className="flex size-5 shrink-0 items-center justify-center rounded-full bg-secondary text-xs font-medium text-secondary-foreground tabular-nums">
            {index + 1}
          </span>
          <span className="min-w-0 text-muted-foreground">{step}</span>
        </li>
      ))}
    </ol>
  )
}

/** What a row opens: a page (on this site or another), or something on this one, such as a drawer. */
type ItemRowTarget = {
  href: string
  /** Opens in a tab of its own, as a page that is not Wat2Do's does. */
  newTab?: boolean
  /** Runs as the visitor follows the link. */
  onFollow?: () => void
} | { onOpen: () => void }

/** One row of a list, led by its image tile: a click anywhere on it opens its target. */
function ItemRow({
  cover,
  media,
  title,
  description,
  facts,
  target,
  actions,
  variant = "default",
  size = "sm",
}: Pick<VariantProps<typeof itemVariants>, "variant" | "size"> & {
  /** A picture over the whole row (`ItemCover`). */
  cover?: React.ReactNode
  media: React.ReactNode
  title: React.ReactNode
  description?: React.ReactNode
  /** Short facts instead of a description, a line each: when, where. */
  facts?: React.ReactNode[]
  /** Null for a row that opens nothing, such as a submission still in review. */
  target: ItemRowTarget | null
  /** Its own controls, which keep their clicks; a row without any shows a chevron when it opens something. */
  actions?: React.ReactNode
}) {
  const newTab = target !== null && "href" in target && target.newTab
  const OpensIcon = newTab ? ExternalLink : ChevronRight
  return (
    <Item variant={variant} size={size}>
      {cover ? <ItemCover>{cover}</ItemCover> : null}
      <ItemMedia>{media}</ItemMedia>
      <ItemContent>
        <ItemTitle>
          {target === null ? (
            <span dir="auto">{title}</span>
          ) : "href" in target ? (
            <ItemLink asChild>
              <NextLink dir="auto" href={target.href} onClick={target.onFollow} {...(newTab && { target: "_blank", rel: "noopener noreferrer" })}>{title}</NextLink>
            </ItemLink>
          ) : (
            <ItemLink dir="auto" type="button" onClick={target.onOpen}>
              {title}
            </ItemLink>
          )}
        </ItemTitle>
        {description ? <ItemDescription>{description}</ItemDescription> : null}
        {facts?.length ? <ItemDescription length="lines">{facts.map((fact, index) => <span key={index} dir="auto">{fact}</span>)}</ItemDescription> : null}
      </ItemContent>
      {actions ? (
        <ItemActions>{actions}</ItemActions>
      ) : target ? (
        // Under the row's link, unlike its actions, so a click on it opens the row.
        <OpensIcon aria-hidden="true" className="size-4 text-muted-foreground" />
      ) : null}
    </Item>
  )
}

export {
  Item,
  ItemGroup,
  ItemRow,
  ItemMedia,
  ItemContent,
  ItemActions,
  ItemTitle,
  ItemLink,
  ItemDescription,
  ItemFooter,
  ItemSteps,
}
export type { ItemRowTarget }
