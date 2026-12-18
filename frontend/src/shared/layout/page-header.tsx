import * as React from "react"
import Link from "next/link"

import { Stack } from "@/shared/layout/stack"
import { KEPT_FILTERS_PENDING_HIDES_RESULTS } from "@/shared/lib/keptFiltersInitScript"
import { cn } from "@/shared/lib/utils"
import { Button } from "@/shared/ui/button"
import { ArrowLeft } from "lucide-react"
import type { LucideIcon } from "lucide-react"

type PageHeaderBack =
  | {
      label: React.ReactNode
      href: React.ComponentProps<typeof Link>["href"]
      onClick?: never
    }
  | {
      label: React.ReactNode
      href?: never
      onClick: () => void
    }

// Omit the HTML "title" attribute so our ReactNode title is not narrowed to string.
type PageHeaderProps = Omit<React.ComponentProps<"header">, "title"> & {
  title?: React.ReactNode
  /** A badge beside the title, centred on its line. */
  badge?: React.ReactNode
  description?: React.ReactNode
  actions?: React.ReactNode
  actionsPlacement?: "back" | "heading"
  back?: PageHeaderBack
  icon?: LucideIcon
  variant?: "default" | "listing"
  /**
   * A listing header whose last row (the filter bar) floats over the content
   * below: the backdrop stops above that row, the content rises under it, the
   * row keeps clear of the content's rounded edges, and only the header's own
   * controls take pointer input. It scrolls with that content instead of
   * sticking, so the bar always covers the same top band of it.
   */
  overlaysContent?: boolean
  /**
   * A loading state's stand-in for the page's header. Its title is not a
   * heading: the page streams in after its loading state, so the page's HTML
   * holds both, and only the page's own title is its h1.
   */
  placeholder?: boolean
}

function PageHeader({
  title,
  badge,
  description,
  actions,
  actionsPlacement = "back",
  back,
  icon: Icon,
  variant = "default",
  overlaysContent = false,
  placeholder = false,
  children,
  className,
  ...props
}: PageHeaderProps) {
  // A page's controls (back, actions) are of no use on paper, so a printed page shows only its heading.
  const backButton = back ? (
    "href" in back ? (
      <Button asChild variant="outline" size="sm" data-slot="page-back" data-skeleton-key="page-back" className="print:hidden">
        <Link href={back.href}>
          <ArrowLeft />
          {back.label}
        </Link>
      </Button>
    ) : (
      <Button
        type="button"
        variant="outline"
        size="sm"
        data-slot="page-back"
        className="print:hidden"
        onClick={back.onClick}
      >
        <ArrowLeft />
        {back.label}
      </Button>
    )
  ) : null

  const Title = placeholder ? "div" : "h1"
  const heading = title || description || Icon ? (
    <Stack direction="horizontal" gap={3} align="center">
      {Icon ? (
        <Stack
          direction="horizontal"
          align="center"
          justify="center"
          className="size-12 shrink-0 rounded-full bg-primary/20 text-primary"
        >
          <Icon className="size-6" />
        </Stack>
      ) : null}
      <Stack direction="vertical" gap={1}>
        {title ? (
          <Stack direction="horizontal" gap={3} align="center" wrap>
            {/* A title sits in rows that shrink to fit the screen, so a word too long
                for a line (a handle, an address) may break anywhere rather than hold
                the row wider than the page. */}
            <Title
              data-slot="page-header-title"
              data-skeleton-key="page-title"
              aria-hidden={placeholder || undefined}
              className={cn(
                "font-semibold text-foreground wrap-anywhere",
                variant === "listing" ? "text-lg leading-snug" : "text-2xl",
              )}
            >
              {title}
            </Title>
            {badge}
          </Stack>
        ) : null}
        {description ? (
          <p
            data-slot="page-header-description"
            data-skeleton-key="page-description"
            className={cn("text-muted-foreground wrap-anywhere", variant === "listing" && "text-sm")}
          >
            {description}
          </p>
        ) : null}
      </Stack>
    </Stack>
  ) : null

  const actionGroup = actions ? (
    <Stack
      data-slot="page-header-actions"
      data-skeleton-key="page-actions"
      direction="horizontal"
      gap={2}
      align="center"
      wrap
      className="print:hidden"
    >
      {actions}
    </Stack>
  ) : null
  const actionsBesideBack = Boolean(back && actionsPlacement === "back")
  // A listing's title and the sentence under it lead into the page and scroll away with it,
  // so the bar that sticks keeps only the listing's own controls.
  const listingIntro = variant === "listing" ? heading : null
  const headerHeading = listingIntro ? null : heading

  const header = (
    <header
      data-slot="page-header"
      data-variant={variant}
      // Paint beyond the page gutters without widening or moving the header controls. A listing
      // header sits flush with the top of the scroller: PageFrame drops its top padding for it
      // (a negative margin cannot do this, since a sticky box never rises above the scroller's padding),
      // so the header's own small top padding is all the room under the navigation.
      // Overlaying the content, the filter bar drops 0.875rem and the content starts 0.75rem above it, so
      // it sits 0.875rem below the search and the bar floats 0.75rem inside it: --listing-overlay-backdrop
      // is the bar's row, the header's bottom padding and that 0.75rem; --listing-overlay-rise adds the
      // 0.5rem gap the page's Stack keeps below the header.
      // A sticky header would let the content scroll on under the bar (and its
      // backdrop), so one that overlays content scrolls with it.
      // A listing's results follow its header; while the reader's kept filters may still replace them, they stay hidden.
      data-overlays-content={overlaysContent || undefined}
      className={cn(
        variant === "listing" && KEPT_FILTERS_PENDING_HIDES_RESULTS,
        variant === "listing" && "z-20 isolate m-0 shrink-0 bg-background pb-2 before:pointer-events-none before:absolute before:inset-y-0 before:left-1/2 before:-z-10 before:w-screen before:-translate-x-1/2 before:bg-background before:content-['']",
        variant === "listing" && "pt-5",
        variant === "listing" && !overlaysContent && "sticky top-0",
        variant === "listing" && overlaysContent && "relative pointer-events-none -mb-(--listing-overlay-rise) bg-transparent [--listing-overlay-backdrop:3.5rem] [--listing-overlay-rise:4rem] before:bottom-(--listing-overlay-backdrop) *:pointer-events-auto [&_[data-skeleton-key=filter-bar]]:px-3 [&_[data-skeleton-key=filter-bar]]:pt-3.5",
        className,
      )}
      {...props}
    >
      {/* A page header's controls (back, actions) sit well clear of its title. */}
      <Stack gap={variant === "listing" ? 3 : 6}>
        {back ? (
          <Stack
            direction="horizontal"
            gap={3}
            align="center"
            justify="between"
            wrap
          >
            {backButton}
            {actionsBesideBack ? actionGroup : null}
          </Stack>
        ) : null}
        {headerHeading || (!actionsBesideBack && actionGroup) ? (
          <Stack
            direction="horizontal"
            gap={4}
            align="start"
            justify="between"
            wrap
          >
            {headerHeading}
            {!actionsBesideBack ? actionGroup : null}
          </Stack>
        ) : null}
        {children}
      </Stack>
    </header>
  )
  if (!listingIntro) return header

  return (
    <>
      {/* A listing's intro (its H1 and dated lead) is for crawlers and screen readers only:
          on screen the list starts with its count and filters. */}
      <div data-slot="page-header-intro" className="sr-only">
        {listingIntro}
      </div>
      {header}
    </>
  )
}

export { PageHeader }
export type { PageHeaderBack, PageHeaderProps }
