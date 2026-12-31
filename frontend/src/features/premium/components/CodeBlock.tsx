import type { ComponentProps } from "react";
import { cn } from "@/shared/lib/utils";

/** Code on its own surface. It always reads left to right, and long lines wrap instead of scrolling. */
export function CodeBlock({ className, inset = false, ...props }: ComponentProps<"pre"> & {
  /** Inside a panel: a quiet fill instead of a second border. */
  inset?: boolean;
}) {
  return (
    <pre
      dir="ltr"
      className={cn(
        "rounded-xl p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere]",
        inset ? "bg-muted" : "border border-border bg-surface sm:p-5",
        className,
      )}
      {...props}
    />
  );
}
