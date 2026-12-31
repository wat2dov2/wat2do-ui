import type { ReactNode } from "react";
import { Lock } from "lucide-react";
import { useTranslation } from "react-i18next";
import { usePremiumCheckout } from "@/features/premium/hooks/usePremium";
import { planPhrase } from "@/features/premium/lib/premiumFormat";
import { useJoinPlanStore } from "@/features/premium/store/joinPlan.store";
import { CARD_GRID_CLASS, EVENT_CARD_IMAGE_HEIGHT } from "@/shared/constants/ui";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { cn } from "@/shared/lib/utils";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Skeleton } from "@/shared/ui/skeleton";

/** Enough to fill the rows that show on the widest screen; the grid cuts off the rest. */
const LOCKED_CARD_COUNT = 24;

/**
 * Only the grid's first rows have a height, however many cards fit side by
 * side: the rows with the free cards (two on a phone, else one), then a short
 * one that fades into the page under the count.
 */
const LOCKED_GRID_CLASS =
  "auto-rows-[0] grid-rows-[auto_auto_11rem] overflow-hidden [mask-image:linear-gradient(to_bottom,black_calc(100%_-_11rem),transparent)] md:grid-rows-[auto_11rem]";

interface LockedCardsProps {
  offer: ApiPremiumResponse;
  /** The few cards anybody can see. */
  children: ReactNode;
  /** How many more a member sees; null while that is loading. */
  more: number | null;
}

/** The list as someone who has not joined sees it: a few real cards, then how many more there are. */
export function LockedCards({ offer, children, more }: LockedCardsProps) {
  const { t, i18n } = useTranslation();
  const checkout = usePremiumCheckout();
  const plan = useJoinPlanStore((state) => state.plan);
  return (
    <div data-slot="locked-cards">
      <div className={cn(CARD_GRID_CLASS, LOCKED_GRID_CLASS)} role="list" aria-busy={more === null}>
        {children}
        {Array.from({ length: LOCKED_CARD_COUNT }, (_, index) => (
          <div
            key={index}
            aria-hidden="true"
            className="flex items-center justify-center rounded-xl bg-muted text-muted-foreground"
            style={{ height: EVENT_CARD_IMAGE_HEIGHT }}
          >
            <Lock className="size-5" />
          </div>
        ))}
      </div>
      <Stack gap={4} align="center" className="relative -mt-16 text-center">
        <Stack gap={1} align="center">
          <p className="text-3xl font-semibold tracking-[-0.02em] text-foreground sm:text-4xl">
            {more === null ? (
              <Skeleton className="h-[1lh] w-40" />
            ) : (
              t("premium.locked.title", { number: more.toLocaleString(i18n.language) })
            )}
          </p>
          <p className="text-muted-foreground">{t("premium.locked.text")}</p>
        </Stack>
        <LoadingButton
          size="cta"
          isLoading={checkout.leaving}
          onClick={() => checkout.leave(plan)}
        >
          {t("premium.plans.join", { plan: planPhrase(plan, offer.prices, t, i18n.language) })}
        </LoadingButton>
      </Stack>
    </div>
  );
}
