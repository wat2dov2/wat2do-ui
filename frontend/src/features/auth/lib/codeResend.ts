import authentication from "../../../../../backend/controlbox/authentication.json" with { type: "json" };

/** The shortest wait between two codes. The API sets none, only how many an address gets in a while. */
export const RESEND_WAIT_MS = 30_000;
/** How long "Sent a new code" stays before the countdown takes its place. */
export const SENT_NOTICE_MS = 4_000;

/** How many codes the API sends one address (`code_send_limit`) in how long, before it answers 429. */
const SEND_LIMIT = {
  codes: authentication.code_send_limit,
  windowMs: authentication.code_send_window_minutes * 60_000,
};

export interface ResendWait {
  fromMs: number;
  untilMs: number;
}

export interface CodeSends {
  /** When each code went out, oldest first. */
  sentAtMs: readonly number[];
  /** The wait before the next one may be asked for. */
  wait: ResendWait;
}

/** A code went out: the next one waits half a minute, or until the API would send this address another. */
export function codeSent(earlierMs: readonly number[], nowMs: number, limit = SEND_LIMIT): CodeSends {
  const sentAtMs = [...earlierMs, nowMs];
  const heldBack =
    sentAtMs.length >= limit.codes ? sentAtMs[sentAtMs.length - limit.codes] + limit.windowMs : 0;
  return { sentAtMs, wait: { fromMs: nowMs, untilMs: Math.max(nowMs + RESEND_WAIT_MS, heldBack) } };
}

/** The API refused to send another yet and said how long to wait (`Retry-After`). */
export function codeRefused(sends: CodeSends, nowMs: number, retryAfterSeconds: number): CodeSends {
  return { ...sends, wait: { fromMs: nowMs, untilMs: nowMs + retryAfterSeconds * 1000 } };
}

/** Whole seconds left of a wait, and how much of it that is (1 at its start, 0 once over). */
export function waitLeft({ fromMs, untilMs }: ResendWait, nowMs: number): { seconds: number; share: number } {
  const seconds = Math.max(0, Math.ceil((untilMs - nowMs) / 1000));
  return { seconds, share: Math.min(1, (seconds * 1000) / (untilMs - fromMs)) };
}

/**
 * Drains a wait's bar at one steady speed, from full at its start to empty at its
 * end, and returns what stops it. It starts from what is really left, and finds
 * that place again when the tab comes back to the front: a phone that slept stops
 * the animation's clock, not the wait.
 */
export function drainWaitBar(bar: Element, { fromMs, untilMs }: ResendWait): () => void {
  const drain = bar.animate(
    { transform: ["scaleX(1)", "scaleX(0)"] },
    { duration: untilMs - fromMs, easing: "linear", fill: "forwards" },
  );
  const catchUp = () => {
    drain.currentTime = Date.now() - fromMs;
  };
  catchUp();
  document.addEventListener("visibilitychange", catchUp);
  return () => {
    document.removeEventListener("visibilitychange", catchUp);
    drain.cancel();
  };
}

/** A countdown's clock: "0:29", "12:05". */
export function formatWait(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}
