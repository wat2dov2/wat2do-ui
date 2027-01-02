import type { TFunction } from "i18next";

import { isHelpPlace } from "@/features/contact/lib/help";
import type { SiteMessageAnswer } from "@/features/contact/lib/siteMessage";
import { controlBox } from "@/shared/config/controlBox";
import { formatTimeUntil } from "@/shared/utils/date";

/** What a visitor reads instead of an answer. */
export interface NoAnswer {
  text: string;
  /** Sending the same words again can work. */
  canAskAgain: boolean;
  /** A person writes back, if they can. */
  needsEmail: boolean;
}

export function noAnswer({ unanswered, cards, can_write_back }: SiteMessageAnswer, t: TFunction, language: string): NoAnswer {
  if (cards.places.some(isHelpPlace)) return { text: t("siteMessage.help.now"), canAskAgain: false, needsEmail: false };

  const when = formatTimeUntil(unanswered?.seconds ?? 0, language);
  const waits = { canAskAgain: false, needsEmail: false };
  const byPerson = { canAskAgain: false, needsEmail: !can_write_back };
  switch (unanswered?.type) {
    case "person_limit":
      return { ...waits, text: t("siteMessage.unanswered.personLimit", { ...controlBox.siteMessages.answerLimit, when }) };
    case "network_limit":
      return { ...waits, text: t("siteMessage.unanswered.networkLimit", { when }) };
    case "day_limit":
      return { ...byPerson, text: t("siteMessage.unanswered.dayLimit", { when }) };
    case "month_limit":
      return { ...byPerson, text: t("siteMessage.unanswered.monthLimit") };
    case "failed":
      return { text: t("siteMessage.unanswered.failed"), canAskAgain: true, needsEmail: false };
    case "lost":
      return { text: t("siteMessage.unanswered.lost"), canAskAgain: true, needsEmail: false };
    case "refused":
      return { ...waits, text: t("siteMessage.unanswered.refused") };
    default:
      // An older API gives no reason, and one newer than this page another.
      return { ...byPerson, text: t("siteMessage.received") };
  }
}
