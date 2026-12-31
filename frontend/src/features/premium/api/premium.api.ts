import type { ApiEventSummaryResponse, ApiPositionResponse } from "@/shared/generated";
import { api } from "@/shared/services/apiClient";

export type StudentPlan = "month" | "term";
export type PremiumPlan = StudentPlan | "company";

/** What the career tier offers this account: whether it is in, what it costs and what is in it today. */
export interface PremiumOffer {
  access: "none" | "member";
  company_access: "none" | "member";
  /** The server's Stripe key is a test key, so no real money moves. */
  test_mode: boolean;
  prices: {
    currency: string;
    month_cents: number;
    term_cents: number;
    company_month_cents: number;
  };
  schools: number;
  counts: {
    events: number;
    online: number;
    open: number;
    positions: number;
    companies: number;
    by_topic: Record<string, number>;
    positions_by_topic: Record<string, number>;
  };
  data_limits: { page_size: number; per_minute: number; per_month: number };
}

/** What the career labels add to an event or a position. */
interface CareerLabels {
  topics: string[];
  exam: "mcat" | "lsat" | null;
  online: boolean;
  open_to: "everyone" | "any_student" | "own_school" | "members" | "unknown";
  companies: string[];
  company_role: "hosts" | "sponsors" | "attends" | null;
}

export type CareerEvent = ApiEventSummaryResponse & CareerLabels;
export type CareerPosition = ApiPositionResponse & CareerLabels;

export interface CareerPage<T> {
  items: T[];
  /** How many there are, also while `locked` holds back all but the first few. */
  total: number;
  page: number;
  total_pages: number;
  locked: boolean;
}

export interface CareerFilters {
  topic: string | null;
  school: string;
  search: string;
  /** Events only. */
  online: boolean;
  /** Events only: the ones that say any student may come. */
  open: boolean;
}

export interface BillingPlan {
  plan: PremiumPlan;
  status: "active" | "past_due" | "canceled";
  renews_at: string | null;
  ends_at: string | null;
  price_cents: number;
  currency: string;
}

export interface PremiumBilling {
  membership: BillingPlan | null;
  company: BillingPlan | null;
  card: { brand: string; last4: string; exp: string } | null;
  invoices: {
    date: string;
    amount_cents: number;
    currency: string;
    status: "paid" | "open" | "void";
    url: string | null;
  }[];
}

export interface PremiumApiKey {
  id: string;
  last4: string;
  created_at: string;
  requests_this_month: number;
}

export function fetchPremiumOffer(): Promise<PremiumOffer> {
  return api.get<PremiumOffer>("/premium");
}

function careerQuery(filters: CareerFilters, page: number): string {
  const query = new URLSearchParams({ page: String(page) });
  if (filters.topic) query.set("topic", filters.topic);
  if (filters.school) query.set("school", filters.school);
  if (filters.search) query.set("q", filters.search);
  if (filters.online) query.set("online", "true");
  if (filters.open) query.set("open", "true");
  return query.toString();
}

export function fetchCareerEvents(filters: CareerFilters, page: number): Promise<CareerPage<CareerEvent>> {
  return api.get<CareerPage<CareerEvent>>(`/premium/events?${careerQuery(filters, page)}`);
}

export function fetchCareerPositions(filters: CareerFilters, page: number): Promise<CareerPage<CareerPosition>> {
  return api.get<CareerPage<CareerPosition>>(`/premium/positions?${careerQuery(filters, page)}`);
}

/** One real record, exactly as the company API sends it. */
export function fetchDataSample(): Promise<Record<string, unknown>> {
  return api.get<Record<string, unknown>>("/premium/data-sample");
}

export function startPremiumCheckout(plan: PremiumPlan): Promise<{ url: string }> {
  return api.post<{ url: string }>("/premium/checkout", { plan });
}

export function fetchPremiumBilling(): Promise<PremiumBilling> {
  return api.get<PremiumBilling>("/premium/billing");
}

export function openBillingPortal(): Promise<{ url: string }> {
  return api.post<{ url: string }>("/premium/billing/portal");
}

/** Stops the plan at the end of the time already paid for. */
export function cancelPremiumPlan(plan: PremiumPlan): Promise<void> {
  return api.post<void>("/premium/billing/cancel", { plan });
}

export function resumePremiumPlan(plan: PremiumPlan): Promise<void> {
  return api.post<void>("/premium/billing/resume", { plan });
}

export function fetchPremiumApiKeys(): Promise<PremiumApiKey[]> {
  return api.get<PremiumApiKey[]>("/premium/api-keys");
}

/** The only answer that ever holds the whole key. */
export function createPremiumApiKey(): Promise<PremiumApiKey & { key: string }> {
  return api.post<PremiumApiKey & { key: string }>("/premium/api-keys");
}

export function deletePremiumApiKey(id: string): Promise<void> {
  return api.delete<void>(`/premium/api-keys/${id}`);
}
