import type { TFunction } from "i18next";
import { DoorOpen, Globe } from "lucide-react";
import type { CareerEvent } from "@/features/premium/api/premium.api";
import type { CardBadge } from "@/shared/ui/event-card-content";

/** Whether someone from another school can come, and whether they can from home: icons that say so when tapped. */
export function careerBadges(event: Pick<CareerEvent, "online" | "open_to">, t: TFunction): CardBadge[] {
  const badges: CardBadge[] = [];
  if (event.online) {
    badges.push({ text: t("premium.list.online"), tooltip: t("premium.card.online"), size: "lg", icon: Globe, iconOnly: true });
  } else if (event.open_to === "everyone" || event.open_to === "any_student") {
    badges.push({ text: t("premium.list.open"), tooltip: t("premium.card.open"), size: "lg", icon: DoorOpen, iconOnly: true });
  }
  return badges;
}

/** "Deloitte, KPMG", or nothing when the post names no company. */
export function companyLine(companies: readonly string[], locale: string): string {
  return new Intl.ListFormat(locale, { style: "narrow", type: "unit" }).format(companies);
}
