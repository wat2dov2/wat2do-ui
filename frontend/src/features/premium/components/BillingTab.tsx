import { useState, type ReactNode } from "react";
import { CreditCard, ReceiptText } from "lucide-react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { ApiKeys } from "@/features/premium/components/ApiKeys";
import { BillingRow, BillingSkeleton } from "@/features/premium/components/BillingSkeleton";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { useBillingPortal, useChangePlan, usePremiumBilling } from "@/features/premium/hooks/usePremium";
import { cardBrand, formatBillingDate, pricePhrase } from "@/features/premium/lib/premiumFormat";
import { ROUTES } from "@/shared/constants/routes";
import { EmptyState } from "@/shared/feedback";
import type { ApiPremiumBillingResponse, ApiPremiumMembership, ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { LoadingButton } from "@/shared/ui/loading-button";
import { SettingsCard } from "@/shared/ui/settings-card";
import { formatCents } from "@/shared/utils/currency";

/** One plan: what it costs, when it is paid next or when it stops, and stopping it or letting it go on. */
function PlanRow({ plan }: { plan: ApiPremiumMembership }) {
  const { t, i18n } = useTranslation();
  const [asking, setAsking] = useState(false);
  // Once cancelled a plan has an end and no next payment, while the question is still closing.
  const paidUntil = plan.renews_at ?? plan.ends_at;
  const cancel = useChangePlan("cancel");
  const resume = useChangePlan("resume");
  const isCompany = plan.plan === "company";
  const name = isCompany ? t("premium.billing.company") : t("premium.name");
  const date = (iso: string) => formatBillingDate(iso, i18n.language);
  const over = plan.status === "canceled";
  const failed = plan.status === "past_due";
  const stopping = !over && plan.ends_at !== null;

  let text: string | null = null;
  if (over) text = plan.ends_at ? t("premium.billing.ended", { date: date(plan.ends_at) }) : null;
  else if (stopping) text = t("premium.billing.ends", { date: date(plan.ends_at!) });
  else if (failed) text = t("premium.billing.pastDueText");
  else if (plan.renews_at) {
    text = t("premium.billing.next", { price: formatCents(plan.price_cents, plan.currency, i18n.language), date: date(plan.renews_at) });
  }

  let action: ReactNode;
  if (over) {
    action = (
      <Button asChild variant="outline">
        <NextLink href={isCompany ? ROUTES.PREMIUM_DATA : ROUTES.PREMIUM}>{t("premium.billing.joinAgain")}</NextLink>
      </Button>
    );
  } else if (stopping) {
    action = (
      <LoadingButton isLoading={resume.isPending} onClick={() => resume.mutate(plan.plan)}>
        {t("premium.billing.resume")}
      </LoadingButton>
    );
  } else {
    action = <Button variant="outline" onClick={() => setAsking(true)}>{t("premium.billing.cancel")}</Button>;
  }

  return (
    <BillingRow action={action}>
      <div className="flex flex-wrap items-center gap-2">
        <h2 className="text-lg font-semibold text-foreground">{name}</h2>
        <Badge variant={failed ? "destructive" : over || stopping ? "muted" : "success"}>
          {t(failed ? "premium.billing.pastDue" : over || stopping ? "premium.billing.ending" : "premium.billing.active")}
        </Badge>
      </div>
      <p className="mt-1 text-foreground">{pricePhrase(plan.plan, plan.price_cents, plan.currency, t, i18n.language)}</p>
      {text ? <p className="mt-1 text-sm leading-relaxed text-pretty text-muted-foreground">{text}</p> : null}
      <ConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => cancel.mutate(plan.plan, { onSettled: () => setAsking(false) })}
        title={t("premium.billing.cancelTitle", { plan: name })}
        description={t(isCompany ? "premium.billing.cancelTextCompany" : "premium.billing.cancelText", {
          date: paidUntil ? date(paidUntil) : "",
        })}
        cancelLabel={t("premium.billing.keep")}
        confirmLabel={t("premium.billing.cancel")}
        isLoading={cancel.isPending}
      />
    </BillingRow>
  );
}

/** The card every plan is paid with. `wanted` once a payment on it failed: changing it is then the thing to do. */
function CardRow({ card, wanted }: { card: NonNullable<ApiPremiumBillingResponse["card"]>; wanted: boolean }) {
  const { t } = useTranslation();
  const portal = useBillingPortal();
  return (
    <BillingRow
      action={
        <LoadingButton variant={wanted ? "primary" : "outline"} isLoading={portal.leaving} onClick={() => portal.leave()}>
          {t("premium.billing.changeCard")}
        </LoadingButton>
      }
    >
      <p className="flex items-center gap-2 text-foreground">
        <CreditCard className="size-5 shrink-0 text-muted-foreground" />
        {t("premium.billing.card", { brand: cardBrand(card.brand), last4: card.last4 })}
      </p>
      <p className="mt-1 ps-7 text-sm text-muted-foreground">{t("premium.billing.cardExpires", { exp: card.exp })}</p>
    </BillingRow>
  );
}

function Payments({ invoices }: { invoices: ApiPremiumBillingResponse["invoices"] }) {
  const { t, i18n } = useTranslation();
  return (
    <SettingsCard>
      <h2 className="text-lg font-semibold text-foreground">{t("premium.billing.payments")}</h2>
      <ul className="flex flex-col gap-4">
        {invoices.map((invoice, index) => (
          <li key={`${invoice.date}-${index}`} className="grid grid-cols-[1fr_auto_5.5rem] items-center gap-x-4">
            <span className="min-w-0 text-foreground">{formatBillingDate(invoice.date, i18n.language, "medium")}</span>
            <span className="flex items-center gap-2 text-foreground">
              {invoice.status === "open" ? <Badge variant="warning">{t("premium.billing.open")}</Badge> : null}
              {formatCents(invoice.amount_cents, invoice.currency, i18n.language)}
            </span>
            {invoice.url ? (
              <Button asChild variant="outline" size="sm">
                <a href={invoice.url} target="_blank" rel="noreferrer">{t("premium.billing.receipt")}</a>
              </Button>
            ) : <span />}
          </li>
        ))}
      </ul>
    </SettingsCard>
  );
}

/** Settings > Billing: the plans, the card, the company's API keys and every payment so far. */
export function BillingTab({ offer }: { offer: ApiPremiumResponse }) {
  const { t } = useTranslation();
  const { data: billing, isError, isRefetching, refetch } = usePremiumBilling();
  if (!billing) {
    return isError ? (
      <SettingsCard>
        <EmptyState
          role="alert"
          title={t("premium.billing.loadFailed")}
          action={<LoadingButton variant="outline" isLoading={isRefetching} onClick={() => void refetch()}>{t("common.tryAgain")}</LoadingButton>}
        />
      </SettingsCard>
    ) : <BillingSkeleton />;
  }
  const { membership, company, card } = billing;
  // Stripe withdrew a void one, so nobody paid it or has to.
  const payments = billing.invoices.filter((invoice) => invoice.status !== "void");
  const hasPlan = membership !== null || company !== null;
  const paymentFailed = membership?.status === "past_due" || company?.status === "past_due";
  return (
    <Stack gap={4}>
      <SettingsCard>
        {membership ? <PlanRow plan={membership} /> : null}
        {company ? <PlanRow plan={company} /> : null}
        {hasPlan ? null : (
          <EmptyState
            icon={<ReceiptText />}
            title={t("premium.billing.emptyTitle")}
            description={t("premium.billing.emptyText")}
            action={<Button asChild><NextLink href={ROUTES.PREMIUM}>{t("premium.billing.emptyAction")}</NextLink></Button>}
          />
        )}
        {card ? <CardRow card={card} wanted={paymentFailed} /> : null}
        {offer.test_mode ? <TestModeNote /> : null}
      </SettingsCard>
      {offer.company_access === "member" ? <ApiKeys monthlyLimit={offer.data_limits.per_month} /> : null}
      {payments.length > 0 ? <Payments invoices={payments} /> : null}
    </Stack>
  );
}
