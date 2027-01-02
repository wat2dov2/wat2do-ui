import * as React from "react"

import { Stack } from "@/shared/layout/stack"
import { Separator } from "@/shared/ui/separator"
import { cn } from "@/shared/lib/utils"

type SectionProps = Omit<React.ComponentProps<"section">, "title"> & {
  title?: React.ReactNode
  description?: React.ReactNode
  /** Controls for the whole section (See all, scroll arrows), at the end of its title row. */
  actions?: React.ReactNode
  variant?: "plain" | "surface" | "divided"
  /** `display` for the one section a page is built around. */
  titleSize?: "default" | "display"
}

function Section({
  title,
  description,
  actions,
  variant = "plain",
  titleSize = "default",
  className,
  children,
  ...props
}: SectionProps) {
  const hasHeader = Boolean(title || description)
  const header = <SectionHeader title={title} description={description} variant={variant} titleSize={titleSize} />

  return (
    <section
      data-slot="section"
      data-variant={variant}
      className={cn(
        titleSize === "display" ? "space-y-5" : "space-y-3",
        variant === "surface" &&
          "bg-surface border border-border rounded-xl p-6",
        className
      )}
      {...props}
    >
      {hasHeader && actions ? (
        <Stack direction="horizontal" align="center" justify="between" gap={2}>
          {header}
          <Stack data-slot="section-actions" direction="horizontal" align="center" gap={1} className="shrink-0">
            {actions}
          </Stack>
        </Stack>
      ) : hasHeader ? header : null}
      {children}
    </section>
  )
}

function SectionHeader({ title, description, variant, titleSize }: Pick<SectionProps, "title" | "description" | "variant" | "titleSize">) {
  return (
    <Stack direction="vertical" gap={variant === "divided" ? 2 : 1} className="min-w-0">
      {title ? (
        <h2
          data-slot="section-title"
          className={cn(
            "font-semibold text-foreground",
            titleSize === "display" ? "text-[26px] leading-tight font-bold sm:text-3xl" : variant === "divided" ? "text-sm" : "text-lg",
          )}
        >
          {title}
        </h2>
      ) : null}
      {variant === "divided" && title ? <Separator /> : null}
      {description ? (
        <p
          data-slot="section-description"
          className="text-sm text-muted-foreground"
        >
          {description}
        </p>
      ) : null}
    </Stack>
  )
}

export { Section }
export type { SectionProps }
