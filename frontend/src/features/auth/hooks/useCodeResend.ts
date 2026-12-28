import { useEffect, useState } from "react";

import {
  codeRefused,
  codeSent,
  SENT_NOTICE_MS,
  waitLeft,
} from "@/features/auth/lib/codeResend";
import type { CodeSendResult } from "@/features/auth/hooks/useEmailOtpFlow";

export type CodeResendState = "waiting" | "ready" | "sending" | "sent";

/**
 * The code screen's Resend button, from the moment the first code went out:
 * what it is doing, and how long until another code can be asked for.
 */
export function useCodeResend(send: () => Promise<CodeSendResult>) {
  const [sends, setSends] = useState(() => codeSent([], Date.now()));
  const [nowMs, setNowMs] = useState(sends.wait.fromMs);
  const [activity, setActivity] = useState<"sending" | "sent" | null>(null);
  const left = waitLeft(sends.wait, nowMs);
  const isWaiting = left.seconds > 0;

  useEffect(() => {
    if (!isWaiting) return;
    const timer = window.setInterval(() => setNowMs(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [isWaiting, sends.wait]);

  useEffect(() => {
    if (activity !== "sent") return;
    const timer = window.setTimeout(() => setActivity(null), SENT_NOTICE_MS);
    return () => window.clearTimeout(timer);
  }, [activity]);

  const state: CodeResendState = activity ?? (isWaiting ? "waiting" : "ready");

  const resend = async () => {
    if (state !== "ready") return;
    setActivity("sending");
    const { sent, retryAfterSeconds } = await send();
    const answeredMs = Date.now();
    setNowMs(answeredMs);
    if (sent) {
      setSends((current) => codeSent(current.sentAtMs, answeredMs));
    } else if (retryAfterSeconds !== null) {
      setSends((current) => codeRefused(current, answeredMs, retryAfterSeconds));
    }
    setActivity(sent ? "sent" : null);
  };

  return { state, isWaiting, wait: sends.wait, left, resend };
}
