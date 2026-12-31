import type { TFunction } from "i18next";
import type { PremiumOffer, PremiumPlan } from "@/features/premium/api/premium.api";
import { formatShortPrice } from "@/shared/utils/currency";

/** "January 30, 2027" in the reader's locale. */
export function formatBillingDate(iso: string, locale: string): string {
  return new Intl.DateTimeFormat(locale, { dateStyle: "long" }).format(new Date(iso));
}

const TERM_MONTHS = 4;

/** "$5 a month", "$12 a term" or "$99 a month", from the server's prices. */
export function planPhrase(plan: PremiumPlan, prices: PremiumOffer["prices"], t: TFunction, locale: string): string {
  const cents = { month: prices.month_cents, term: prices.term_cents, company: prices.company_month_cents }[plan];
  return t(plan === "term" ? "premium.plans.term" : "premium.plans.month", {
    price: formatShortPrice(cents, prices.currency, locale),
  });
}

/** What the term plan works out to each month. */
export function termPricePerMonth(prices: PremiumOffer["prices"], locale: string): string {
  return formatShortPrice(prices.term_cents / TERM_MONTHS, prices.currency, locale);
}

/** "Tony" out of "Tony Qiu", or null for an account without a name. */
export function firstName(fullName: string | null): string | null {
  return fullName?.trim().split(/\s+/)[0] || null;
}
