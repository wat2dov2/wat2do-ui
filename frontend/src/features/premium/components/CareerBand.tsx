"use client";

import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { LandingSection } from "@/features/landing/components/LandingSection";
import { FieldLinks } from "@/features/premium/components/FieldTiles";
import { useCareerTierShown, usePremiumOffer } from "@/features/premium/hooks/usePremium";
import { ALL_CAREER_FIELDS, careerFields } from "@/features/premium/lib/careerFields";
import { ROUTES } from "@/shared/constants/routes";
import { Stack } from "@/shared/layout";
import { Button } from "@/shared/ui/button";

/** The career tier's one place on the landing page, for whoever it is open to. Its answers lead to the page with one chosen. */
export function CareerBand() {
  const { t } = useTranslation();
  const shown = useCareerTierShown();
  const { offer, hidden } = usePremiumOffer();
  if (!shown || hidden) return null;
  return (
    <LandingSection
      title={t("premium.question.title")}
      // One sentence, spread over its lines, so no word is left alone on the last.
      description={<span className="block text-balance">{t("premium.landing")}</span>}
    >
      <Stack gap={6} align="start">
        <div className="w-full">
          {/* Until the counts are there, every answer there can be. */}
          <FieldLinks fields={offer ? careerFields(offer.counts) : ALL_CAREER_FIELDS} />
        </div>
        <Button asChild size="cta">
          <NextLink href={ROUTES.PREMIUM}>{t("premium.see")}</NextLink>
        </Button>
      </Stack>
    </LandingSection>
  );
}
