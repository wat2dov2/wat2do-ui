import type { TFunction } from "i18next";
import { DoorOpen, Globe, MessageCircleQuestionMark } from "lucide-react";
import type { CareerEvent } from "@/features/premium/api/premium.api";
import type { CardBadge } from "@/shared/ui/event-card-content";

/**
 * Whether someone from another school can come, and whether they can from home:
 * icons that say so when tapped. A post that does not say who may come is never
 * taken for an open one.
 */
export function careerBadges(
  event: Pick<CareerEvent, "online" | "open_to" | "school">,
  ownSchool: string | null | undefined,
  t: TFunction,
): CardBadge[] {
  const icon = (text: string, tooltip: string, Icon: typeof Globe): CardBadge[] => [
    { text, tooltip, size: "lg", icon: Icon, iconOnly: true },
  ];
  if (event.online) return icon(t("premium.list.online"), t("premium.card.online"), Globe);
  if (event.open_to === "everyone" || event.open_to === "any_student") {
    return icon(t("premium.list.open"), t("premium.card.open"), DoorOpen);
  }
  if (event.open_to === "unknown" && event.school !== ownSchool) {
    return icon(t("premium.card.ask"), t("premium.card.ask"), MessageCircleQuestionMark);
  }
  return [];
}

/** "With Deloitte, KPMG", or nothing when the post names no company. */
export function companyLine(companies: readonly string[], locale: string, t: TFunction): string {
  if (companies.length === 0) return "";
  return t("premium.card.with", {
    companies: new Intl.ListFormat(locale, { style: "short", type: "unit" }).format(companies),
  });
}
