import { useState } from "react"
import { CheckCircle2, Circle } from "lucide-react"
import { useTranslation } from "react-i18next"

import { cn } from "@/shared/lib/utils"
import { Spinner } from "@/shared/ui/spinner"

type StepState = "done" | "now" | "next"

/** Where one step of some work stands: done, being done, or still to come. */
function StepMark({ state, className }: { state: StepState; className?: string }) {
  const { t } = useTranslation()
  if (state === "done") {
    return <CheckCircle2 role="img" aria-label={t("common.done")} className={cn("size-5 text-success", className)} />
  }
  if (state === "now") {
    return <Spinner aria-hidden className={cn("size-5 motion-reduce:animate-none", className)} />
  }
  return <Circle aria-hidden className={cn("size-5 text-muted-foreground", className)} />
}

interface StepLineProps {
  state: Exclude<StepState, "next">
  label: string
  /** The work is over: the line leaves, and what it was for takes its place. */
  leaving?: boolean
}

/**
 * The step being done now, on one line that changes in place: the last words
 * leave upwards as the next ones come up behind them. It is for the eye alone,
 * so a screen reader needs words of its own beside it, once.
 */
function StepLine({ state, label, leaving = false }: StepLineProps) {
  const [shown, setShown] = useState<{ label: string; last: string | null }>({ label, last: null })
  if (shown.label !== label) setShown({ label, last: shown.label })

  return (
    <div
      data-slot="step-line"
      aria-hidden="true"
      className={cn(
        "flex h-[1lh] items-center gap-2 text-muted-foreground select-none motion-safe:duration-(--motion-base)",
        leaving
          ? "pointer-events-none fill-mode-forwards motion-safe:animate-out motion-safe:fade-out-0 motion-reduce:hidden"
          : "motion-safe:animate-in motion-safe:fade-in-0",
      )}
    >
      <StepMark state={state} className="size-4 shrink-0" />
      <span className="grid min-w-0 flex-1 *:col-start-1 *:row-start-1 *:truncate *:motion-safe:duration-(--motion-base)">
        {shown.last === null ? null : (
          <span
            key={`last-${shown.last}`}
            className="fill-mode-forwards motion-safe:animate-out motion-safe:fade-out-0 motion-safe:slide-out-to-top-1 motion-reduce:hidden"
          >
            {shown.last}
          </span>
        )}
        <span
          key={shown.label}
          className={cn(shown.last !== null && "motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-bottom-1")}
        >
          {shown.label}
        </span>
      </span>
    </div>
  )
}

export { StepLine, StepMark }
export type { StepState }
