import type { TFunction } from "i18next";
import { DoorOpen, Globe, MessageCircleQuestionMark, type LucideIcon } from "lucide-react";
import { normalizePosition } from "@/features/positions/api/positionService";
import type { CareerEvent, CareerPosition } from "@/features/premium/api/premium.api";
import type { Position } from "@/shared/types";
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
): (CardBadge & { icon: LucideIcon })[] {
  const icon = (text: string, tooltip: string, Icon: LucideIcon) => [
    { text, tooltip, size: "lg" as const, icon: Icon, iconOnly: true },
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

/** The position as the position card and its drawer take it. The deadline its text states (`closes_on`) wins over the stored one. */
export function careerPosition({ closes_on, ...position }: CareerPosition): Position {
  const normal = normalizePosition(position);
  return closes_on && closes_on !== position.deadline_date
    ? { ...normal, deadline_date: closes_on, deadline_at: null }
    : normal;
}

/** "With Deloitte, KPMG", or nothing when the post names no company. */
export function companyLine(companies: readonly string[], locale: string, t: TFunction): string {
  if (companies.length === 0) return "";
  return t("premium.card.with", {
    companies: new Intl.ListFormat(locale, { style: "short", type: "unit" }).format(companies),
  });
}
