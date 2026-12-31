"use client";

import type { ReactNode } from "react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { LandingHeading } from "@/features/landing/components/LandingSection";
import { CodeBlock } from "@/features/premium/components/CodeBlock";
import { JoinAlert } from "@/features/premium/components/JoinAlert";
import { PremiumGate } from "@/features/premium/components/PremiumGate";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { useDataSample, useJoinState, usePremiumCheckout } from "@/features/premium/hooks/usePremium";
import { readableJson, splitJsonLine } from "@/features/premium/lib/jsonText";
import { planPhrase } from "@/features/premium/lib/premiumFormat";
import { API_BASE_URL } from "@/shared/config/api";
import { profileTabPath, SETTINGS_TABS } from "@/shared/constants/routes";
import type { ApiPremiumResponse } from "@/shared/generated";
import { Container, Stack } from "@/shared/layout";
import { getBrandCanonicalUrl } from "@/shared/lib/seo";
import { Alert, AlertTitle } from "@/shared/ui/alert";
import { Button } from "@/shared/ui/button";
import { CopyButton } from "@/shared/ui/copy-button";
import { LoadingButton } from "@/shared/ui/loading-button";
import { Skeleton } from "@/shared/ui/skeleton";

const EXAMPLE = `curl "${getBrandCanonicalUrl(`${API_BASE_URL}/data/v1/events`)}?topic=tech&online=true" \\
  -H "Authorization: Bearer w2d_your_key"`;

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

/** One part of the page: what it is on the left, the thing itself beside it. */
function DataSection({ title, text, children }: { title: string; text?: string; children: ReactNode }) {
  return (
    <section className="grid gap-5 lg:grid-cols-[minmax(0,1fr)_minmax(0,2fr)] lg:gap-16">
      <div>
        <h2 className="text-2xl font-semibold text-foreground">{title}</h2>
        {text ? <p className="mt-2 leading-relaxed text-pretty text-muted-foreground">{text}</p> : null}
      </div>
      <div className="min-w-0">{children}</div>
    </section>
  );
}

function SampleRecord() {
  const { t } = useTranslation();
  const { data: sample, isError, isPending } = useDataSample();
  // Nothing to show yet: the page is complete without it.
  if (isError || (!isPending && !sample)) return null;
  return (
    <DataSection title={t("premium.data.recordTitle")} text={t("premium.data.recordText")}>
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
    </DataSection>
  );
}

function DataPageContent({ offer }: { offer: ApiPremiumResponse }) {
  const { t, i18n } = useTranslation();
  const checkout = usePremiumCheckout();
  const hasPlan = offer.company_access === "member";
  const joined = useJoinState(hasPlan);
  const plan = planPhrase("company", offer.prices, t, i18n.language);
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <Container>
      <JoinAlert state={joined} />
      {joined === "joined" ? (
        <Alert variant="success" className="mb-6" role="status">
          <AlertTitle>{t("premium.data.joined")}</AlertTitle>
        </Alert>
      ) : null}
      <Stack gap={12} className="pt-2 pb-8 sm:gap-16">
        <Stack gap={6} align="start">
          <LandingHeading
            as="h1"
            title={t("premium.data.title")}
            description={t("premium.data.intro", { schools: number(offer.schools), plan })}
          />
          {hasPlan ? (
            <Button asChild size="cta-lg">
              <NextLink href={profileTabPath(SETTINGS_TABS.BILLING)}>{t("premium.data.manageKeys")}</NextLink>
            </Button>
          ) : (
            <LoadingButton
              size="cta-lg"
              isLoading={checkout.isPending || checkout.isSuccess}
              onClick={() => checkout.mutate("company")}
            >
              {t("premium.data.getKey", { plan })}
            </LoadingButton>
          )}
          {offer.test_mode && !hasPlan ? <TestModeNote /> : null}
        </Stack>

        <SampleRecord />

        <DataSection title={t("premium.data.tryTitle")} text={t("premium.data.tryText")}>
          <Stack gap={3} align="start">
            <CodeBlock className="w-full">{EXAMPLE}</CodeBlock>
            <CopyButton text={EXAMPLE} />
          </Stack>
        </DataSection>

        <DataSection title={t("premium.data.filtersTitle")} text={t("premium.data.filtersText")}>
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
        </DataSection>

        <DataSection title={t("premium.data.limitsTitle")}>
          <p className="max-w-2xl leading-relaxed text-pretty text-muted-foreground">
            {t("premium.data.limits", {
              minute: number(offer.data_limits.per_minute),
              month: number(offer.data_limits.per_month),
              page: number(offer.data_limits.page_size),
            })}
          </p>
        </DataSection>
      </Stack>
    </Container>
  );
}

/** `/next/data`: the career events as data for companies, what a record looks like and what it costs. */
export function CareerDataPage({ notFound }: { notFound: ReactNode }) {
  return <PremiumGate notFound={notFound}>{(offer) => <DataPageContent offer={offer} />}</PremiumGate>;
}
