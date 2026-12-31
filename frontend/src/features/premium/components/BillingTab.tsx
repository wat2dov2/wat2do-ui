import { useState, type ReactNode } from "react";
import { ReceiptText } from "lucide-react";
import NextLink from "next/link";
import { useTranslation } from "react-i18next";
import { ApiKeys } from "@/features/premium/components/ApiKeys";
import { BILLING_PADDING, BillingHead, BillingRow, BillingSkeleton } from "@/features/premium/components/BillingPanel";
import { CardMark } from "@/features/premium/components/CardMark";
import { TestModeNote } from "@/features/premium/components/TestModeNote";
import { useBillingPortal, useChangePlan, usePremiumBilling, usePremiumOffer } from "@/features/premium/hooks/usePremium";
import { cardBrand, formatBillingDate, planState } from "@/features/premium/lib/premiumFormat";
import { ROUTES } from "@/shared/constants/routes";
import { EmptyState } from "@/shared/feedback";
import type { ApiPremiumBillingResponse, ApiPremiumMembership, ApiPremiumPlan, ApiPremiumResponse } from "@/shared/generated";
import { Stack } from "@/shared/layout";
import { Badge } from "@/shared/ui/badge";
import { Button } from "@/shared/ui/button";
import { ConfirmDialog } from "@/shared/ui/confirm-dialog";
import { ItemGroup } from "@/shared/ui/item";
import { LoadingButton } from "@/shared/ui/loading-button";
import { cn } from "@/shared/lib/utils";
import { formatCents } from "@/shared/utils/currency";

type Invoice = ApiPremiumBillingResponse["invoices"][number];

const STATE_BADGES = {
  active: { variant: "success", label: "premium.billing.active" },
  stopping: { variant: "muted", label: "premium.billing.stopping" },
  late: { variant: "warning", label: "premium.billing.pastDue" },
  over: { variant: "muted", label: "premium.billing.over" },
} as const;

/** The name a plan is sold under. */
function usePlanName() {
  const { t } = useTranslation();
  return (plan: ApiPremiumPlan) => t(plan === "company" ? "premium.data.name" : "premium.name");
}

/** An amount, which keeps its currency's sign in place where the page reads from the right. */
function Amount({ cents, currency }: { cents: number; currency: Invoice["currency"] }) {
  const { i18n } = useTranslation();
  return <span dir="ltr">{formatCents(cents, currency, i18n.language)}</span>;
}

/** One plan: what it costs and until when, the card it is paid with, and stopping it, letting it go on or starting it again. */
function PlanPanel({ plan, card, termMonths, children }: {
  plan: ApiPremiumMembership;
  card: ApiPremiumBillingResponse["card"];
  termMonths: number;
  /** What only this plan has. */
  children?: ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const planName = usePlanName();
  const [asking, setAsking] = useState(false);
  // How it stood when they asked: cancelled, it has no next payment any more, and the question is still closing.
  const paidUntil = plan.renews_at ?? plan.ends_at;
  const cancel = useChangePlan("cancel");
  const resume = useChangePlan("resume");
  const portal = useBillingPortal();
  const isCompany = plan.plan === "company";
  const state = planState(plan);
  const badge = STATE_BADGES[state];
  const date = (iso: string) => formatBillingDate(iso, i18n.language);

  let text: string | null = null;
  if (state === "over") text = plan.ends_at && t("premium.billing.ended", { date: date(plan.ends_at) });
  else if (state === "stopping") text = plan.ends_at && t("premium.billing.ends", { date: date(plan.ends_at) });
  else if (state === "active") text = plan.renews_at && t("premium.billing.renews", { date: date(plan.renews_at) });

  let action: ReactNode;
  if (state === "over") {
    action = (
      <Button asChild variant="outline">
        <NextLink href={isCompany ? ROUTES.PREMIUM_DATA : ROUTES.PREMIUM}>{t("premium.billing.joinAgain")}</NextLink>
      </Button>
    );
  } else if (state === "stopping") {
    action = (
      <LoadingButton isLoading={resume.isPending} onClick={() => resume.mutate(plan.plan)}>
        {t("premium.billing.resume")}
      </LoadingButton>
    );
  } else {
    action = <Button variant="outline" onClick={() => setAsking(true)}>{t("premium.billing.cancel")}</Button>;
  }

  return (
    <ItemGroup role="group" aria-label={planName(plan.plan)}>
      <BillingHead
        name={
          <>
            <h2 className="text-lg leading-7 font-semibold text-foreground">{planName(plan.plan)}</h2>
            <Badge variant={badge.variant}>{t(badge.label)}</Badge>
          </>
        }
        price={
          <span className={state === "over" ? "text-muted-foreground" : "text-foreground"}>
            <Amount cents={plan.price_cents} currency={plan.currency} />
          </span>
        }
        text={text}
        period={plan.plan === "term" ? t("premium.plans.perTerm", { months: termMonths }) : t("premium.plans.perMonth")}
      />
      {state === "late" ? (
        <div role="alert" className={cn("flex flex-col items-start justify-between gap-3 bg-warning/10 text-sm text-foreground sm:flex-row sm:items-center sm:gap-6", BILLING_PADDING)}>
          <p className="text-pretty">
            {plan.pay_by && new Date(plan.pay_by) > new Date()
              ? t("premium.billing.payBy", { date: date(plan.pay_by) })
              : t("premium.billing.paused")}
          </p>
          <LoadingButton isLoading={portal.leaving} onClick={() => portal.leave()}>{t("premium.billing.updateCard")}</LoadingButton>
        </div>
      ) : null}
      {state === "over" ? null : (
        <BillingRow
          label={t("premium.billing.card")}
          // A payment that failed has its own button above.
          action={state === "late" ? undefined : (
            <LoadingButton variant="outline" isLoading={portal.leaving} onClick={() => portal.leave()}>
              {t(card ? "premium.billing.changeCard" : "premium.billing.addCard")}
            </LoadingButton>
          )}
        >
          {card ? (
            <div className="flex items-center gap-3">
              <CardMark brand={card.brand} />
              <div className="min-w-0">
                <p>{t("premium.billing.cardNumber", { brand: cardBrand(card.brand), last4: card.last4 })}</p>
                <p className="text-muted-foreground">{t("premium.billing.cardExpires", { exp: card.exp })}</p>
              </div>
            </div>
          ) : t("premium.billing.noCard")}
        </BillingRow>
      )}
      <BillingRow label={t("premium.billing.plan")} action={action}>
        {t(plan.plan === "term" ? "premium.plans.byTerm" : "premium.plans.byMonth")}
      </BillingRow>
      {children}
      <ConfirmDialog
        isOpen={asking}
        onClose={() => setAsking(false)}
        onConfirm={() => cancel.mutate(plan.plan, { onSettled: () => setAsking(false) })}
        title={t("premium.billing.cancelTitle", { plan: planName(plan.plan) })}
        description={t(isCompany ? "premium.billing.cancelTextCompany" : "premium.billing.cancelText", {
          date: paidUntil ? date(paidUntil) : "",
        })}
        cancelLabel={t("premium.billing.keep")}
        confirmLabel={t("premium.billing.cancel")}
        isLoading={cancel.isPending}
      />
    </ItemGroup>
  );
}

/** What became of a payment, when that is not simply that it was paid. */
function InvoiceBadge({ invoice }: { invoice: Invoice }) {
  const { t, i18n } = useTranslation();
  if (invoice.status === "open") return <Badge variant="warning">{t("premium.billing.open")}</Badge>;
  if (invoice.status === "refunded") return <Badge variant="muted">{t("premium.billing.refunded")}</Badge>;
  if (invoice.refunded_cents === 0) return null;
  // Kept in one piece inside the sentence, as `Amount` keeps it on its own.
  const price = `\u2066${formatCents(invoice.refunded_cents, invoice.currency, i18n.language)}\u2069`;
  return <Badge variant="muted">{t("premium.billing.partlyRefunded", { price })}</Badge>;
}

/** Every payment on a line of its own; on a phone what and when stand above each other. */
function Payments({ invoices }: { invoices: Invoice[] }) {
  const { t, i18n } = useTranslation();
  const planName = usePlanName();
  return (
    <ItemGroup role="group" aria-label={t("premium.billing.payments")}>
      <h2 className={cn("text-lg leading-7 font-semibold text-foreground", BILLING_PADDING)}>{t("premium.billing.payments")}</h2>
      {invoices.length === 0 ? (
        <p className={cn("text-sm text-muted-foreground", BILLING_PADDING)}>{t("premium.billing.noPayments")}</p>
      ) : (
        <ul className="divide-y divide-border text-sm">
          {invoices.map((invoice, index) => (
            <li
              key={`${invoice.date}-${index}`}
              className="grid grid-cols-[minmax(0,1fr)_auto_auto] items-center gap-x-4 px-4 py-2 sm:grid-cols-[7.5rem_minmax(0,1fr)_auto_auto] sm:px-5"
            >
              <p className="row-start-2 text-muted-foreground sm:row-start-1">{formatBillingDate(invoice.date, i18n.language, "medium")}</p>
              <p className="flex flex-wrap items-center gap-x-2.5 gap-y-1 text-foreground max-sm:row-start-1">
                {invoice.plan ? planName(invoice.plan) : null}
                <InvoiceBadge invoice={invoice} />
              </p>
              <p className="text-end tabular-nums text-foreground max-sm:row-span-2"><Amount cents={invoice.amount_cents} currency={invoice.currency} /></p>
              <p className="flex min-h-11 min-w-16 items-center justify-end max-sm:row-span-2">
                {invoice.url ? (
                  <a
                    href={invoice.url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex min-h-11 min-w-11 items-center justify-end font-medium text-foreground underline underline-offset-4"
                  >
                    {t(invoice.status === "open" ? "premium.billing.pay" : "premium.billing.receipt")}
                  </a>
                ) : null}
              </p>
            </li>
          ))}
        </ul>
      )}
    </ItemGroup>
  );
}

function Billing({ billing, offer }: { billing: ApiPremiumBillingResponse; offer: ApiPremiumResponse }) {
  const { t } = useTranslation();
  const { membership, company, card } = billing;
  // Stripe withdrew a void one, so nobody paid it or has to.
  const payments = billing.invoices.filter((invoice) => invoice.status !== "void");
  const termMonths = offer.prices.term_months;
  if (!membership && !company) {
    return (
      <ItemGroup>
        <EmptyState
          icon={<ReceiptText />}
          title={t("premium.billing.emptyTitle")}
          description={t("premium.billing.emptyText")}
          action={<Button asChild><NextLink href={ROUTES.PREMIUM}>{t("premium.see")}</NextLink></Button>}
          className="px-4"
        />
      </ItemGroup>
    );
  }
  return (
    <>
      {offer.test_mode ? <TestModeNote /> : null}
      {membership ? <PlanPanel plan={membership} card={card} termMonths={termMonths} /> : null}
      {company ? (
        <PlanPanel plan={company} card={card} termMonths={termMonths}>
          {offer.company_access === "member" ? <ApiKeys monthlyLimit={offer.data_limits.per_month} /> : null}
        </PlanPanel>
      ) : null}
      <Payments invoices={payments} />
    </>
  );
}

/** Settings > Billing: a panel for each plan, with its card, what can be done about it and the data plan's keys, and every payment so far. */
export function BillingTab() {
  const { t } = useTranslation();
  const billing = usePremiumBilling();
  const { offer, failed, retry, retrying } = usePremiumOffer();
  if (billing.data && offer) {
    return <Stack gap={4}><Billing billing={billing.data} offer={offer} /></Stack>;
  }
  if (!billing.isError && !failed) return <BillingSkeleton />;
  const tryAgain = () => {
    if (billing.isError) void billing.refetch();
    if (failed) retry();
  };
  return (
    <ItemGroup>
      <EmptyState
        role="alert"
        title={t("premium.billing.loadFailed")}
        action={<LoadingButton variant="outline" isLoading={billing.isRefetching || retrying} onClick={tryAgain}>{t("common.tryAgain")}</LoadingButton>}
        className="px-4"
      />
    </ItemGroup>
  );
}
