import * as React from "react"

import { cn } from "@/shared/lib/utils"
import { createAdaptivePressHandlers, isNestedInteractiveTarget } from "@/shared/hooks/useMouseDownPress"
import { Stack } from "@/shared/layout/stack"
import { Pagination } from "@/shared/ui/Pagination"
import { Skeleton } from "@/shared/ui/skeleton"

type TableProps = React.ComponentProps<"table"> & {
  pagination?: React.ComponentProps<typeof Pagination>
}

function Table({ className, pagination, ...props }: TableProps) {
  return (
    <Stack gap={3} data-slot="table-layout">
      {pagination && <Pagination {...pagination} />}
      <div
        data-slot="table-container"
        className="relative w-full overflow-hidden rounded-xl border border-border bg-surface"
      >
        <div className="w-full overflow-x-auto">
          <table
            data-slot="table"
            className={cn("w-full caption-bottom text-sm", className)}
            {...props}
          />
        </div>
      </div>
    </Stack>
  )
}

function TableHeader({ className, ...props }: React.ComponentProps<"thead">) {
  return (
    <thead
      data-slot="table-header"
      className={cn(
        "bg-secondary [&_tr]:border-b [&_tr:first-child_th:first-child]:rounded-tl-xl [&_tr:first-child_th:last-child]:rounded-tr-xl",
        className
      )}
      {...props}
    />
  )
}

function TableBody({ className, ...props }: React.ComponentProps<"tbody">) {
  return (
    <tbody
      data-slot="table-body"
      className={cn(
        "[&_tr:last-child]:border-0 [&_tr:last-child_td:first-child]:rounded-bl-xl [&_tr:last-child_td:last-child]:rounded-br-xl",
        className
      )}
      {...props}
    />
  )
}


type TableRowProps = React.ComponentProps<"tr"> & {
  /** Row opens something on click, e.g. a detail drawer. */
  interactive?: boolean
}

function TableRow({ className, interactive, onClick, onMouseDown, onKeyDown, ...props }: TableRowProps) {
  const activationHandlers: Pick<React.ComponentProps<"tr">, "onClick" | "onMouseDown"> = interactive ? createAdaptivePressHandlers({
    onClick: event => { if (!isNestedInteractiveTarget(event)) onClick?.(event as React.MouseEvent<HTMLTableRowElement>); },
    onMouseDown: event => onMouseDown?.(event as React.MouseEvent<HTMLTableRowElement>),
  }) : { onClick, onMouseDown }
  const handlers = interactive ? {
    onMouseDown: (event: React.MouseEvent<HTMLTableRowElement>) => {
      if (!isNestedInteractiveTarget(event)) activationHandlers.onMouseDown?.(event)
    },
    onClick: (event: React.MouseEvent<HTMLTableRowElement>) => {
      if (!isNestedInteractiveTarget(event)) activationHandlers.onClick?.(event)
    },
  } : activationHandlers

  return (
    <tr
      data-slot="table-row"
      tabIndex={interactive ? 0 : undefined}
      onKeyDown={event => {
        onKeyDown?.(event)
        if (interactive && !event.defaultPrevented && event.target === event.currentTarget && (event.key === "Enter" || event.key === " ")) {
          event.preventDefault()
          event.currentTarget.click()
        }
      }}
      {...handlers}
      className={cn(
        "hover:bg-surface-hover data-[state=selected]:bg-secondary border-b transition-colors",
        interactive && "cursor-pointer",
        className
      )}
      {...props}
    />
  )
}

function TableHead({ className, ...props }: React.ComponentProps<"th">) {
  return (
    <th
      data-slot="table-head"
      className={cn(
        "h-10 px-2 text-start align-middle text-xs font-semibold whitespace-nowrap text-secondary-foreground [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        className
      )}
      {...props}
    />
  )
}

type TableCellProps = React.ComponentProps<"td"> & {
  variant?: "default" | "prose"
}

function TableCell({ className, variant = "default", ...props }: TableCellProps) {
  return (
    <td
      data-slot="table-cell"
      className={cn(
        "p-2 align-middle whitespace-nowrap [&:has([role=checkbox])]:pr-0 [&>[role=checkbox]]:translate-y-[2px]",
        variant === "prose" && "min-w-48 max-w-md whitespace-normal break-words",
        className
      )}
      {...props}
    />
  )
}


/** Keep the real column headings while only the unknown rows are loading. */
function TableSkeletonRows({ columns, rows = 5 }: { columns: number; rows?: number }) {
  return <>{Array.from({ length: rows }, (_, row) => (
    <TableRow key={row} aria-hidden="true" data-slot="table-skeleton-row">
      {Array.from({ length: columns }, (_, column) => (
        <TableCell key={column}>
          <Skeleton className="my-2 h-4 w-3/4 min-w-12" />
        </TableCell>
      ))}
    </TableRow>
  ))}</>
}

export {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
  TableSkeletonRows,
}
