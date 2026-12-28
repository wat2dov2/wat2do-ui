import * as React from "react"

import { Stack } from "@/shared/layout/stack"
import { cn } from "@/shared/lib/utils"

/** The goose kicking a rock (Tony's drawing). A static file, so only a page that shows it asks for it. */
const GOOSE = { src: "/images/goose-kicking-rock.svg", width: 1077, height: 1008 }

type EmptyStateProps = React.ComponentProps<"div"> & {
  /** What a small panel or an error shows above its title. */
  icon?: React.ReactNode
  /**
   * `page` is a whole page or list with nothing in it: the goose, a larger title
   * and a page's room around them. `panel` is a part of one, or an error.
   */
  variant?: "panel" | "page"
  title: React.ReactNode
  description?: React.ReactNode
  action?: React.ReactNode
}

function EmptyState({
  icon,
  variant = "panel",
  title,
  description,
  action,
  className,
  ...props
}: EmptyStateProps) {
  return (
    <div
      data-slot="empty-state"
      className={cn(
        "flex flex-col items-center justify-center text-center",
        variant === "page" ? "py-10" : "py-12",
        className
      )}
      {...props}
    >
      <Stack direction="vertical" gap={variant === "page" ? 4 : 3} align="center">
        {variant === "page" ? (
          <img
            data-slot="empty-state-goose"
            src={GOOSE.src}
            width={GOOSE.width}
            height={GOOSE.height}
            alt=""
            decoding="async"
            className="h-auto w-36 md:w-44"
          />
        ) : icon ? (
          <div
            data-slot="empty-state-icon"
            className="text-muted-foreground [&_svg]:size-12"
          >
            {icon}
          </div>
        ) : null}
        <Stack direction="vertical" gap={1} align="center">
          <p
            data-slot="empty-state-title"
            className={cn(
              "text-foreground",
              variant === "page" ? "text-lg font-semibold" : "font-medium"
            )}
          >
            {title}
          </p>
          {description ? (
            <p
              data-slot="empty-state-description"
              className="max-w-md text-balance text-sm text-muted-foreground"
            >
              {description}
            </p>
          ) : null}
        </Stack>
        {action ? (
          <div data-slot="empty-state-action">{action}</div>
        ) : null}
      </Stack>
    </div>
  )
}

export { EmptyState }
export type { EmptyStateProps }
