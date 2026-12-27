import { useEffect, useRef } from "react";
import { Check, Clock } from "lucide-react";
import { useTranslation } from "react-i18next";

import { useCodeResend } from "@/features/auth/hooks/useCodeResend";
import type { CodeSendResult } from "@/features/auth/hooks/useEmailOtpFlow";
import { drainWaitBar, formatWait, type ResendWait } from "@/features/auth/lib/codeResend";
import { useMediaQuery } from "@/shared/hooks/useMediaQuery";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { Button } from "@/shared/ui/button";
import { Spinner } from "@/shared/ui/spinner";

/**
 * The wait as a bar that drains from full to empty. Under that animation it
 * stands at the `share` left, a step each second, which is all that readers who
 * prefer reduced motion see.
 */
function WaitBar({ wait, share }: { wait: ResendWait; share: number }) {
  const barRef = useRef<HTMLSpanElement>(null);
  const reducedMotion = useMediaQuery("(prefers-reduced-motion: reduce)");

  useEffect(() => {
    if (reducedMotion || !barRef.current) return;
    return drainWaitBar(barRef.current, wait);
  }, [wait, reducedMotion]);

  return (
    <span aria-hidden className="h-1 w-full overflow-hidden rounded-full bg-secondary">
      <span
        ref={barRef}
        className="block h-full origin-left rounded-full bg-primary rtl:origin-right"
        style={{ transform: `scaleX(${share})` }}
      />
    </span>
  );
}

interface CodeResendProps {
  /** Names the line on how long a code takes, so the code field can point to it. */
  expectId: string;
  onResend: () => Promise<CodeSendResult>;
}

/**
 * Under the code field: how long a code takes, a countdown to when another can
 * be asked for, then the button that asks. One button carries every state, so
 * nothing moves under a finger and keyboard focus stays where it was.
 */
export function CodeResend({ expectId, onResend }: CodeResendProps) {
  const { t } = useTranslation();
  const { state, isWaiting, wait, left, resend } = useCodeResend(onResend);

  return (
    <Stack align="center" gap={2}>
      <p id={expectId} className="flex w-full items-center gap-2 rounded-xl bg-muted px-3 py-2 text-sm">
        <Clock className="size-4 shrink-0 text-primary" aria-hidden />
        {t("auth.codeWait.expect")}
      </p>
      <Button
        type="button"
        variant="ghost"
        size="sm"
        onClick={() => void resend()}
        aria-label={t("auth.resendOtp")}
        aria-disabled={state === "ready" ? undefined : true}
        className={cn(
          state !== "ready" && "pointer-events-none",
          state === "waiting" && "text-muted-foreground tabular-nums",
        )}
      >
        {state === "waiting" ? t("auth.codeWait.nextIn", { time: formatWait(left.seconds) }) : null}
        {state === "ready" ? t("auth.resendOtp") : null}
        {state === "sending" ? (
          <>
            <Spinner aria-hidden />
            {t("auth.codeWait.sending")}
          </>
        ) : null}
        {state === "sent" ? (
          <>
            <Check className="text-success" aria-hidden />
            {t("auth.codeWait.sent")}
          </>
        ) : null}
      </Button>
      <p role="status" className="sr-only">
        {state === "sending" ? t("auth.codeWait.sending") : null}
        {state === "sent" ? t("auth.codeWait.sent") : null}
      </p>
      {/* The slot keeps its height once the bar has gone, so the button above stays put. */}
      <div className="flex h-5 w-full items-center">
        {isWaiting ? <WaitBar wait={wait} share={left.share} /> : null}
      </div>
    </Stack>
  );
}
