"use client";

import { useEffect } from "react";
import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { LandingHeading } from "@/features/landing/components/LandingSection";
import { QuestionCards } from "@/features/landing/components/QuestionCards";
import type { ApiPremiumResponse } from "@/shared/generated";
import { CareerList } from "@/features/premium/components/CareerList";
import { CareerPreview } from "@/features/premium/components/CareerPreview";
import { CareerSection } from "@/features/premium/components/CareerSection";
import { FieldChoice } from "@/features/premium/components/FieldTiles";
import { JoinAlert } from "@/features/premium/components/JoinAlert";
import { NameTag } from "@/features/premium/components/NameTag";
import { PlanChoice } from "@/features/premium/components/PlanChoice";
import { PremiumGate, type PremiumPageProps } from "@/features/premium/components/PremiumGate";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { useCareerField } from "@/features/premium/hooks/useCareerField";
import { useJoin, useJoinState, useLinkVisit, useUnpaidNotice, type Join } from "@/features/premium/hooks/usePremium";
import { careerFields } from "@/features/premium/lib/careerFields";
import { careerTabTitle } from "@/features/premium/lib/careerPageMetadata";
import { firstName } from "@/features/premium/lib/premiumFormat";
import { useCareerChoiceStore } from "@/features/premium/store/careerChoice.store";
import { ROUTES } from "@/shared/constants/routes";
import { useConfetti } from "@/shared/hooks";
import { Container, Stack } from "@/shared/layout";
import { Link } from "@/shared/ui/link";

const QUESTIONS = ["schools", "source", "cancel", "free", "job"] as const;

/** What somebody who has not joined sees: one question, what the answer holds, the price, and what people ask. */
function Offer({ offer, join }: { offer: ApiPremiumResponse; join: Join }) {
  const { t, i18n } = useTranslation();
  const [answer, choose] = useCareerField();
  const fields = careerFields(offer.counts);
  const chosen = answer !== null && fields.includes(answer) ? answer : null;
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <Stack gap={12} className="pb-8 sm:gap-20">
      <Stack gap={8} className="sm:gap-12">
        <Stack gap={8}>
          <LandingHeading
            as="h1"
            title={t("premium.question.title")}
            description={t("premium.question.description", { schools: number(offer.schools - 1) })}
          />
          <FieldChoice fields={fields} chosen={chosen} onChoose={choose} />
        </Stack>
        <CareerPreview offer={offer} fields={fields} field={chosen ?? "all"} join={join} />
      </Stack>

      <CareerSection title={t("premium.plans.title")}>
        <PlanChoice offer={offer} join={join} />
      </CareerSection>

      <CareerSection title={t("premium.questions.title")}>
        <QuestionCards
          questions={QUESTIONS.map((key) => ({
            question: t(`premium.questions.${key}.question`),
            answer: t(`premium.questions.${key}.answer`, { schools: number(offer.schools) }),
          }))}
        />
      </CareerSection>

      <p className="text-sm text-muted-foreground">
        {t("premium.dataLink.text")}{" "}
        <Link variant="announcement" href={ROUTES.PREMIUM_DATA}>{t("premium.dataLink.action")}</Link>
      </p>
    </Stack>
  );
}

/** The first look after paying: the name tag is stuck on, and the list is right below. */
function Welcome() {
  const { t } = useTranslation();
  const { userFullName, userEmail } = useAuthState();
  const name = firstName(userFullName, userEmail);
  const { trigger } = useConfetti();
  useEffect(() => trigger(), [trigger]);
  return (
    <Stack direction="horizontal" align="center" gap={8} wrap className="pt-8 pb-4">
      <NameTag className="ms-1 max-w-64" />
      <LandingHeading
        title={name ? t("premium.joined.title", { name }) : t("premium.joined.titleNoName")}
        description={t("premium.joined.text")}
      />
    </Stack>
  );
}

function CareerPageContent({ offer }: { offer: ApiPremiumResponse }) {
  const member = offer.access === "member";
  const plan = useCareerChoiceStore((state) => state.plan);
  const joined = useJoinState(member);
  const { join, leaving } = useJoin(plan, member);
  useLinkVisit();
  useUnpaidNotice();
  if (member) {
    return (
      <>
        {joined === "joined" ? <Welcome /> : null}
        <CareerList offer={offer} />
      </>
    );
  }
  return (
    <Container>
      <Stack gap={6}>
        {offer.test_mode ? <TestModeNote /> : null}
        <JoinAlert state={joined} />
        {/* While a payment is being confirmed, nothing starts another one. */}
        <Offer offer={offer} join={{ join, leaving: leaving || joined === "waiting" }} />
      </Stack>
    </Container>
  );
}

/** The career tier: a member's list, and for everybody else the question it answers. */
export function CareerPage(props: PremiumPageProps) {
  const { t } = useTranslation();
  return (
    <PremiumGate {...props} title={careerTabTitle(t("premium.name"))}>
      {(offer) => <CareerPageContent offer={offer} />}
    </PremiumGate>
  );
}
