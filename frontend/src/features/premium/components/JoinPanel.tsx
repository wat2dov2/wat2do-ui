import { useTranslation } from "react-i18next";
import type { StudentPlan } from "@/features/premium/api/premium.api";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { usePremiumCheckout } from "@/features/premium/hooks/usePremium";
import { planPhrase, termPricePerMonth } from "@/features/premium/lib/premiumFormat";
import { useJoinPlanStore } from "@/features/premium/store/joinPlan.store";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { LoadingButton } from "@/shared/ui/loading-button";
import { RadioOptionGroup } from "@/shared/ui/radio-option-group";

/** Paying by the month or by the term, and the one button that goes on to Stripe. */
export function JoinPanel({ offer }: { offer: ApiPremiumResponse }) {
  const { t, i18n } = useTranslation();
  const checkout = usePremiumCheckout();
  const { plan, setPlan } = useJoinPlanStore();
  const phrase = (option: StudentPlan) => planPhrase(option, offer.prices, t, i18n.language);
  return (
    <Stack gap={3} className="w-full max-w-md">
      <RadioOptionGroup<StudentPlan>
        name="premium-plan"
        label={t("premium.plans.label")}
        value={plan}
        onChange={setPlan}
        options={[
          { value: "month", label: phrase("month"), description: t("premium.plans.monthNote") },
          {
            value: "term",
            label: phrase("term"),
            description: t("premium.plans.termNote", { price: termPricePerMonth(offer.prices, i18n.language) }),
          },
        ]}
      />
      <LoadingButton
        size="cta-lg"
        className="w-full"
        isLoading={checkout.leaving}
        onClick={() => checkout.leave(plan)}
      >
        {t("premium.plans.join", { plan: phrase(plan) })}
      </LoadingButton>
      {offer.test_mode ? <TestModeNote /> : null}
    </Stack>
  );
}
