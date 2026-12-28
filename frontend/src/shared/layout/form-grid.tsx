import * as React from "react"

import { cn } from "@/shared/lib/utils"

const columnClasses = {
  1: "grid-cols-1",
  2: "md:grid-cols-2",
  3: "md:grid-cols-2 lg:grid-cols-3",
  4: "sm:grid-cols-2 xl:grid-cols-4",
  withAction: "grid-cols-1 items-end sm:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto]",
  threeWithAction:
    "grid-cols-1 items-end sm:grid-cols-[minmax(0,1.4fr)_minmax(0,1fr)_minmax(0,1fr)_auto]",
  split: "grid-cols-2 items-start [&>*]:min-w-0",
  gallery: "grid-cols-[repeat(auto-fit,minmax(min(100%,288px),1fr))] items-start",
  // Cards of one height, which keep their width when a search leaves only a few.
  tiles: "auto-rows-fr grid-cols-[repeat(auto-fill,minmax(min(100%,260px),1fr))] gap-3",
  thumbnails: "grid-cols-[repeat(auto-fill,minmax(160px,1fr))] items-start",
  sidebar:
    "[&>:last-child]:order-first lg:grid-cols-[minmax(0,1fr)_360px] lg:items-start lg:[&>:last-child]:order-none",
} as const

type FormGridColumns = keyof typeof columnClasses

const fixedColumnClasses = {
  1: "grid-cols-1",
  2: "grid-cols-2",
  3: "grid-cols-3",
  4: "grid-cols-4",
} as const

type FormGridProps = React.ComponentProps<"div"> & {
  columns?: FormGridColumns
  as?: React.ElementType
  /** Keep the requested column count at every viewport width. */
  collapse?: boolean
}

function FormGrid({
  as: Component = "div",
  columns = 2,
  collapse = true,
  className,
  ...props
}: FormGridProps) {
  const responsiveColumns =
    !collapse && typeof columns === "number"
      ? fixedColumnClasses[columns]
      : columnClasses[columns]

  return (
    <Component
      data-slot="form-grid"
      data-columns={columns}
      className={cn("grid min-w-0 gap-5 [&>*]:min-w-0", responsiveColumns, className)}
      {...props}
    />
  )
}

export { FormGrid }
export type { FormGridProps, FormGridColumns }
