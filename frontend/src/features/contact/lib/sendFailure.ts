import type { TFunction } from "i18next";

import { ApiError } from "@/shared/services/apiClient";
import { formatTimeUntil } from "@/shared/utils/date";

/** Why a message did not go out, as far as its sender can do something about it. */
export type SendFailure =
  | { reason: "offline" | "unreachable" | "refused" }
  /** Too many came from one network, for this many seconds more. */
  | { reason: "flood"; seconds: number };

/** What went wrong, by its cause: an error's own words are for the console, and in English. */
export function sendFailure(error: unknown): SendFailure {
  if (error instanceof ApiError) {
    if (error.status === 429 && error.retryAfterSeconds !== null) return { reason: "flood", seconds: error.retryAfterSeconds };
    return { reason: error.status >= 500 || error.status === 429 ? "unreachable" : "refused" };
  }
  if (!navigator.onLine) return { reason: "offline" };
  // How a request fails without a response, and how it ends when its time is up.
  const unreached = error instanceof TypeError || error instanceof DOMException;
  return { reason: unreached ? "unreachable" : "refused" };
}

/** What its sender reads over the box, where the message is again. */
export function sendFailureText(failure: SendFailure, t: TFunction, language: string): string {
  switch (failure.reason) {
    case "offline":
      return t("siteMessage.notSent.offline");
    case "unreachable":
      return t("siteMessage.notSent.unreachable");
    case "refused":
      return t("siteMessage.notSent.refused");
    case "flood":
      return t("siteMessage.notSent.flood", { when: formatTimeUntil(failure.seconds, language) });
  }
}
