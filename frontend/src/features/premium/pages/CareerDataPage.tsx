"use client";

import { AppWindow, Bot, CheckCircle, FlaskConical, Newspaper, type LucideIcon } from "lucide-react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { LandingHeading } from "@/features/landing/components/LandingSection";
import { QuestionCards } from "@/features/landing/components/QuestionCards";
import { CareerSection } from "@/features/premium/components/CareerSection";
import { CodeBlock } from "@/features/premium/components/CodeBlock";
import { JoinAlert } from "@/features/premium/components/JoinAlert";
import { PremiumGate, type PremiumPageProps } from "@/features/premium/components/PremiumGate";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { useDataSample, useJoin, useJoinState, useLinkVisit, useUnpaidNotice } from "@/features/premium/hooks/usePremium";
import { readableJson, splitJsonLine } from "@/features/premium/lib/jsonText";
import { planPhrase } from "@/features/premium/lib/premiumFormat";
import { API_BASE_URL } from "@/shared/config/api";
import { profileTabPath, SETTINGS_TABS } from "@/shared/constants/routes";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Container, Stack } from "@/shared/layout";
import { getBrandCanonicalUrl } from "@/shared/lib/seo";
import { Alert, AlertDescription } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { CopyButton } from "@/shared/ui/copy-button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Skeleton } from "@/shared/ui/skeleton";
import { formatShortPrice } from "@/shared/utils/currency";

const EXAMPLE = `curl "${getBrandCanonicalUrl(`${API_BASE_URL}/data/v1/events`)}?topic=tech&online=true" \\
  -H "Authorization: Bearer w2d_your_key"`;

/** What somebody could make with the data. */
const USES: readonly { key: "bot" | "newsletter" | "app" | "research"; Icon: LucideIcon }[] = [
  { key: "bot", Icon: Bot },
  { key: "newsletter", Icon: Newspaper },
  { key: "app", Icon: AppWindow },
  { key: "research", Icon: FlaskConical },
];

const QUESTIONS = ["show", "resell", "inside"] as const;

/** What `/data/v1/events` can be asked for, by its own names; the ones that work alike share a line. */
const FILTERS = [
  { key: "topic", names: ["topic"] },
  { key: "school", names: ["school"] },
  { key: "online", names: ["online"] },
  { key: "open_to", names: ["open_to"] },
  { key: "company", names: ["company"] },
  { key: "time", names: ["starts_after", "starts_before", "updated_after"] },
  { key: "cursor", names: ["cursor"] },
] as const;

/** About as many lines as a record has, so the page keeps its height when the real one arrives. */
const RECORD_LINE_WIDTHS = [
  "4%", "28%", "62%", "18%", "10%", "52%", "50%", "10%", "46%", "58%", "24%", "34%", "56%",
  "8%", "48%", "88%", "74%", "52%", "44%", "22%", "26%", "40%", "38%", "32%", "4%",
] as const;

function SampleRecord() {
  const { t } = useTranslation();
  const { data: sample, isError, isPending } = useDataSample();
  // Nothing to show yet: the page is complete without it.
  if (isError || (!isPending && !sample)) return null;
  return (
    <CareerSection title={t("premium.data.recordTitle")} text={t("premium.data.recordText")}>
      <CodeBlock aria-busy={isPending}>
        {sample
          ? readableJson(sample).split("\n").map((line, index) => {
              const { indent, name, rest } = splitJsonLine(line);
              return (
                // What does not fit continues below, a little further in than the line it belongs to.
                <span key={index} className="block -indent-[4ch]" style={{ paddingInlineStart: `${indent + 4}ch` }}>
                  <span className="text-muted-foreground">{name}</span>
                  {rest}
                </span>
              );
            })
          : RECORD_LINE_WIDTHS.map((width, index) => (
              <span key={index} className="flex h-[1lh] items-center">
                <Skeleton className="h-3" style={{ width }} />
              </span>
            ))}
      </CodeBlock>
    </CareerSection>
  );
}

function DataPageContent({ offer }: { offer: ApiPremiumResponse }) {
  const { t, i18n } = useTranslation();
  const hasPlan = offer.company_access === "member";
  const joined = useJoinState(hasPlan);
  const { join, leaving } = useJoin("company", hasPlan);
  useLinkVisit();
  useUnpaidNotice();
  const plan = planPhrase("company", offer.prices, t, i18n.language);
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <Container>
      <Stack gap={6}>
        {offer.test_mode && !hasPlan ? <TestModeNote /> : null}
        <JoinAlert state={joined} />
        {joined === "joined" ? (
          <Alert variant="success" role="status">
            <CheckCircle aria-hidden="true" />
            <AlertDescription className="text-balance">{t("premium.data.joined")}</AlertDescription>
          </Alert>
        ) : null}
        <Stack gap={12} className="pb-8 sm:gap-20">
          <Stack gap={8} align="start">
            <LandingHeading
              as="h1"
              title={t("premium.data.title")}
              description={t("premium.data.intro", {
                schools: number(offer.schools),
                price: `${formatShortPrice(offer.prices.company_month_cents, offer.prices.currency, i18n.language)} ${offer.prices.currency.toUpperCase()}`,
              })}
            />
            {hasPlan ? (
              <Button asChild size="cta-lg" className="w-full sm:w-auto sm:px-8">
                <NextLink href={profileTabPath(SETTINGS_TABS.BILLING)}>{t("premium.data.manageKeys")}</NextLink>
              </Button>
            ) : (
              // While a payment is being confirmed, nothing starts another one.
              <LoadingButton size="cta-lg" className="w-full sm:w-auto sm:px-8" isLoading={leaving || joined === "waiting"} onClick={join}>
                {t("premium.data.getKey", { plan })}
              </LoadingButton>
            )}
            <ul aria-label={t("premium.data.uses.label")} className="grid gap-x-8 gap-y-3 sm:grid-cols-2 lg:flex">
              {USES.map(({ key, Icon }) => (
                <li key={key} className="flex items-center gap-2.5 text-[15px] text-foreground">
                  <Icon aria-hidden="true" className="size-5 shrink-0 text-muted-foreground" />
                  {t(`premium.data.uses.${key}`)}
                </li>
              ))}
            </ul>
          </Stack>

          <SampleRecord />

          <CareerSection title={t("premium.data.tryTitle")} text={t("premium.data.tryText")}>
            <Stack gap={3} align="start">
              <CodeBlock className="w-full">{EXAMPLE}</CodeBlock>
              <CopyButton text={EXAMPLE} />
            </Stack>
          </CareerSection>

          <CareerSection title={t("premium.data.filtersTitle")} text={t("premium.data.filtersText")}>
            <dl className="grid gap-x-8 gap-y-3 sm:grid-cols-[auto_1fr]">
              {FILTERS.map(({ key, names }) => (
                <div key={key} className="sm:contents">
                  <dt className="font-mono text-[13px] leading-6 text-foreground">
                    {names.map((name) => <span key={name} dir="ltr" className="me-3 sm:me-0 sm:block">{name}</span>)}
                  </dt>
                  <dd className="leading-6 text-pretty text-muted-foreground">{t(`premium.data.filters.${key}`)}</dd>
                </div>
              ))}
            </dl>
          </CareerSection>

          <CareerSection title={t("premium.data.limitsTitle")}>
            <p className="max-w-2xl leading-relaxed text-pretty text-muted-foreground">
              {t("premium.data.limits", {
                minute: number(offer.data_limits.per_minute),
                month: number(offer.data_limits.per_month),
                page: number(offer.data_limits.page_size),
              })}
            </p>
          </CareerSection>

          <CareerSection title={t("premium.questions.title")}>
            <QuestionCards
              questions={QUESTIONS.map((key) => ({
                question: t(`premium.data.questions.${key}.question`),
                answer: t(`premium.data.questions.${key}.answer`),
              }))}
            />
          </CareerSection>
        </Stack>
      </Stack>
    </Container>
  );
}

/** The career events as data for anybody's own project: what it is for, what a record looks like and what it costs. */
export function CareerDataPage(props: PremiumPageProps) {
  const { t } = useTranslation();
  return (
    <PremiumGate {...props} title={t("premium.data.name")}>
      {(offer) => <DataPageContent offer={offer} />}
    </PremiumGate>
  );
}
