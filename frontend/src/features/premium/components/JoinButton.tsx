import type { ComponentProps } from "react";
import { useTranslation } from "react-i18next";
import type { Join } from "@/features/premium/hooks/usePremium";
import { planPhrase } from "@/features/premium/lib/premiumFormat";
import { useCareerChoiceStore } from "@/features/premium/store/careerChoice.store";
import type { ApiPremiumResponse } from "@/shared/generated";
import { LoadingButton } from "@/shared/ui/loading-button";

/** Goes on to pay for the plan picked on the page, and names it. Every one on a page shares its `join`, so none can start a second payment. */
export function JoinButton({ offer, join, ...props }: { offer: ApiPremiumResponse; join: Join } & Pick<ComponentProps<typeof LoadingButton>, "size" | "className">) {
  const { t, i18n } = useTranslation();
  const plan = useCareerChoiceStore((state) => state.plan);
  return (
    <LoadingButton isLoading={join.leaving} onClick={join.join} {...props}>
      {t("premium.plans.join", { plan: planPhrase(plan, offer.prices, t, i18n.language) })}
    </LoadingButton>
  );
}
