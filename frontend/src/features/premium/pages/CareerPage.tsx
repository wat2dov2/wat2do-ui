"use client";

import { useEffect, useState, type ReactNode } from "react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { LandingHeading } from "@/features/landing/components/LandingSection";
import type { PremiumOffer } from "@/features/premium/api/premium.api";
import { CareerList } from "@/features/premium/components/CareerList";
import { JoinPanel } from "@/features/premium/components/JoinPanel";
import { NameTag } from "@/features/premium/components/NameTag";
import { PremiumGate } from "@/features/premium/components/PremiumGate";
import { useJoinState } from "@/features/premium/hooks/usePremium";
import { firstName } from "@/features/premium/lib/premiumFormat";
import { QP } from "@/shared/constants/queryParams";
import { ROUTES } from "@/shared/constants/routes";
import { useConfetti, useMutableSearchParams } from "@/shared/hooks";
import { useSchoolDirectory } from "@/shared/hooks/useSchoolDirectory";
import { Container, Stack } from "@/shared/layout";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { SchoolIcon } from "@/shared/ui/school-icon";
import { Spinner } from "@/shared/ui/spinner";
import { formatShortPrice } from "@/shared/utils/currency";

const INSIDE = ["events", "campus", "companies", "exams"] as const;

/** Every school the list covers, by its crest. */
function SchoolCrests() {
  const { schools } = useSchoolDirectory();
  return (
    <div aria-hidden="true" data-slot="school-crests" className="flex max-w-sm flex-wrap gap-2.5">
      {schools.map((school) => <SchoolIcon key={school.slug} school={school.slug} className="size-7 rounded-md" />)}
    </div>
  );
}

/** What someone who has not joined sees: the promise and its price, the list with the rest held back, and the details. */
function Offer({ offer }: { offer: PremiumOffer }) {
  const { t, i18n } = useTranslation();
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <Stack gap={12} className="sm:gap-20">
      <div className="grid items-center gap-8 pt-2 lg:grid-cols-[minmax(0,1fr)_22rem] lg:gap-16">
        <NameTag className="max-w-56 max-lg:ms-1 max-lg:mt-3 lg:order-1 lg:max-w-88" />
        <Stack gap={6}>
          <LandingHeading
            as="h1"
            title={t("premium.headline")}
            description={t("premium.intro", {
              schools: number(offer.schools),
              price: formatShortPrice(offer.prices.month_cents, offer.prices.currency, i18n.language),
            })}
          />
          <JoinPanel offer={offer} />
        </Stack>
      </div>

      <CareerList offer={offer} />

      <section className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-16">
        <Stack gap={6}>
          <h2 className="text-2xl font-semibold text-foreground sm:text-3xl">{t("premium.inside.title")}</h2>
          <SchoolCrests />
        </Stack>
        <Stack gap={8}>
          <dl className="grid gap-x-12 gap-y-8 sm:grid-cols-2">
            {INSIDE.map((part) => (
              <div key={part}>
                <dt className="font-semibold text-pretty text-foreground">{t(`premium.inside.${part}Title`)}</dt>
                <dd className="mt-1.5 leading-relaxed text-pretty text-muted-foreground">{t(`premium.inside.${part}Text`)}</dd>
              </div>
            ))}
          </dl>
          <p className="max-w-2xl text-sm leading-relaxed text-pretty text-muted-foreground">
            {t("premium.inside.note", { online: number(offer.counts.online), events: number(offer.counts.events) })}
          </p>
        </Stack>
      </section>

      <Stack direction="horizontal" align="center" justify="between" gap={4} wrap className="border-t border-border pt-8 pb-4">
        <div>
          <p className="font-semibold text-foreground">{t("premium.company.title")}</p>
          <p className="mt-1 text-pretty text-muted-foreground">
            {t("premium.company.text", { price: formatShortPrice(offer.prices.company_month_cents, offer.prices.currency, i18n.language) })}
          </p>
        </div>
        <Button asChild variant="outline">
          <NextLink href={ROUTES.PREMIUM_DATA}>{t("premium.company.action")}</NextLink>
        </Button>
      </Stack>
    </Stack>
  );
}

/** The first look after paying: the name tag is stuck on, and the list is right below. */
function Welcome() {
  const { t } = useTranslation();
  const name = firstName(useAuthState().userFullName);
  const { trigger } = useConfetti();
  useEffect(() => trigger(), [trigger]);
  return (
    <Stack direction="horizontal" align="center" gap={8} wrap className="pt-8 pb-4">
      <NameTag landing className="max-w-64" />
      <LandingHeading
        title={name ? t("premium.joined.title", { name }) : t("premium.joined.titleNoName")}
        description={t("premium.joined.text")}
      />
    </Stack>
  );
}

function CareerPageContent({ offer }: { offer: PremiumOffer }) {
  const { t } = useTranslation();
  const [searchParams, setSearchParams] = useMutableSearchParams();
  // Read once: the address is tidied as soon as the membership is there, and the welcome stays.
  const [arrived] = useState(() => searchParams.get(QP.JOINED) === "1");
  const member = offer.access === "member";
  const joined = useJoinState(arrived, member);
  const tidy = joined === "joined" && searchParams.has(QP.JOINED);
  useEffect(() => {
    if (tidy) setSearchParams({}, { replace: true });
  }, [tidy, setSearchParams]);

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
      {joined === "none" ? null : (
        <Alert className="mb-6" role="status">
          {joined === "waiting" ? <Spinner /> : null}
          <AlertDescription>{t(`premium.joined.${joined}`)}</AlertDescription>
        </Alert>
      )}
      <Offer offer={offer} />
    </Container>
  );
}

/** `/next`: the career tier's list for a member, and what it is for someone who has not joined. */
export function CareerPage({ notFound }: { notFound: ReactNode }) {
  return <PremiumGate notFound={notFound}>{(offer) => <CareerPageContent offer={offer} />}</PremiumGate>;
}
