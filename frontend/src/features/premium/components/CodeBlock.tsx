import type { ComponentProps } from "react";
import { cn } from "@/shared/lib/utils";

/** Code on its own surface. It always reads left to right, and long lines wrap instead of scrolling. */
export function CodeBlock({ className, ...props }: ComponentProps<"pre">) {
  return (
    <pre
      dir="ltr"
      className={cn(
        "rounded-xl border border-border bg-surface p-4 font-mono text-[13px] leading-relaxed whitespace-pre-wrap text-foreground [overflow-wrap:anywhere] sm:p-5",
        className,
      )}
      {...props}
    />
  );
}
