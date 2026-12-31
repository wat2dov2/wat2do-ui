import { useTranslation } from "react-i18next";
import type { StudentPlan } from "@/features/premium/api/premium.api";
import { JoinButton } from "@/features/premium/components/JoinButton";
import type { Join } from "@/features/premium/hooks/usePremium";
import { termPricePerMonth } from "@/features/premium/lib/premiumFormat";
import { useCareerChoiceStore } from "@/features/premium/store/careerChoice.store";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { RadioCard } from "@/shared/ui/radio-card";
import { formatShortPrice } from "@/shared/utils/currency";

/** Paying by the month or by the term, and the one button that goes on to pay for it. */
export function PlanChoice({ offer, join }: { offer: ApiPremiumResponse; join: Join }) {
  const { t, i18n } = useTranslation();
  const { plan, setPlan } = useCareerChoiceStore();
  const { prices } = offer;
  const plans: { value: StudentPlan; name: string; cents: number; period: string; saves?: string }[] = [
    { value: "month", name: t("premium.plans.byMonth"), cents: prices.month_cents, period: t("premium.plans.perMonth") },
    {
      value: "term",
      name: t("premium.plans.byTerm"),
      cents: prices.term_cents,
      period: t("premium.plans.perTerm", { months: prices.term_months }),
      saves: t("premium.plans.termSaves", { price: termPricePerMonth(prices, i18n.language) }),
    },
  ];
  return (
    <Stack gap={4}>
      <div role="radiogroup" aria-label={t("premium.plans.label")} className="grid gap-3 sm:grid-cols-2">
        {plans.map(({ value, name, cents, period, saves }) => (
          <RadioCard key={value} name="premium-plan" value={value} checked={plan === value} onChoose={setPlan} className="flex flex-col gap-5 p-5">
            <span className="flex h-7 items-center justify-between gap-3 text-[15px]">
              {name}
              {saves ? <Badge variant="tint-free" size="lg" className="shrink-0">{saves}</Badge> : null}
            </span>
            <span className="flex flex-wrap items-baseline gap-x-2">
              <span className="text-4xl font-semibold tracking-[-0.03em] text-foreground">{formatShortPrice(cents, prices.currency, i18n.language)}</span>
              {/* Readers in two countries see a dollar sign, so the price says whose dollars they are. */}
              <span className="text-[15px] text-muted-foreground">{prices.currency.toUpperCase()} {period}</span>
            </span>
          </RadioCard>
        ))}
      </div>
      <JoinButton offer={offer} join={join} size="cta-lg" className="w-full sm:w-auto sm:self-start sm:px-8" />
      <p className="text-sm text-pretty text-muted-foreground">{t("premium.plans.note")}</p>
    </Stack>
  );
}
