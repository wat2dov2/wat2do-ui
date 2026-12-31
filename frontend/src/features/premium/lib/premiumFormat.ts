import type { TFunction } from "i18next";
import type { ApiPremiumPlan, ApiPremiumResponse } from "@/shared/generated";
import { formatShortPrice } from "@/shared/utils/currency";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

/** "January 30, 2027" in the reader's locale, or "Jan 30, 2027" where a list has little room. */
export function formatBillingDate(iso: string, locale: string, dateStyle: "long" | "medium" = "long"): string {
  return dateTimeFormat(locale, { dateStyle }).format(new Date(iso));
}

/** The term plan is sold as four months, and its text says so. */
const TERM_MONTHS = 4;

/** "$5 a month", or "$12 a term" for the term plan. */
export function pricePhrase(plan: ApiPremiumPlan, cents: number, currency: string, t: TFunction, locale: string): string {
  return t(plan === "term" ? "premium.plans.term" : "premium.plans.month", { price: formatShortPrice(cents, currency, locale) });
}

/** What a plan costs today, from the server's prices. */
export function planPhrase(plan: ApiPremiumPlan, prices: ApiPremiumResponse["prices"], t: TFunction, locale: string): string {
  const cents = { month: prices.month_cents, term: prices.term_cents, company: prices.company_month_cents }[plan];
  return pricePhrase(plan, cents, prices.currency, t, locale);
}

/** What the term plan works out to each month. */
export function termPricePerMonth(prices: ApiPremiumResponse["prices"], locale: string): string {
  return formatShortPrice(prices.term_cents / TERM_MONTHS, prices.currency, locale);
}

/** "Alex" out of "Alex Chen". Most accounts have no name: theirs is what their email starts with, as on the profile. */
export function firstName(fullName: string | null, email: string | null): string | null {
  return fullName?.trim().split(/\s+/)[0] || email?.split("@")[0] || null;
}

/** Stripe's name for a card, "visa", as it is written on the card. */
export function cardBrand(brand: string): string {
  return brand.charAt(0).toUpperCase() + brand.slice(1);
}
