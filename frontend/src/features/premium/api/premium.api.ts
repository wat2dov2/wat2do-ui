import type {
  ApiCareerDataEvent,
  ApiCareerEventsResponse,
  ApiCareerPositionsResponse,
  ApiPremiumApiKey,
  ApiPremiumApiKeyCreated,
  ApiPremiumBillingResponse,
  ApiPremiumPlan,
  ApiPremiumResponse,
} from "@/shared/generated";
import { api } from "@/shared/services/apiClient";

export type StudentPlan = Exclude<ApiPremiumPlan, "company">;
export type CareerEvent = ApiCareerEventsResponse["items"][number];
export type CareerPosition = ApiCareerPositionsResponse["items"][number];

/** A page of either list. */
export type CareerPage<T> = Omit<ApiCareerEventsResponse, "items"> & { items: T[] };

export interface CareerFilters {
  topic: string | null;
  school: string;
  search: string;
  /** Events only. */
  online: boolean;
  /** Events only: the ones that say any student may come. */
  open: boolean;
}

export function fetchPremiumOffer(): Promise<ApiPremiumResponse> {
  return api.get<ApiPremiumResponse>("/premium");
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

export function fetchCareerEvents(filters: CareerFilters, page: number): Promise<ApiCareerEventsResponse> {
  return api.get<ApiCareerEventsResponse>(`/premium/events?${careerQuery(filters, page)}`);
}

export function fetchCareerPositions(filters: CareerFilters, page: number): Promise<ApiCareerPositionsResponse> {
  return api.get<ApiCareerPositionsResponse>(`/premium/positions?${careerQuery(filters, page)}`);
}

/** One real record, exactly as the data API sends it; null while there is none. */
export function fetchDataSample(): Promise<ApiCareerDataEvent | null> {
  return api.get<ApiCareerDataEvent | null>("/premium/data-sample");
}

/** `from` is the code of the link that brought them, which stays with the plan they pay for. */
export function startPremiumCheckout(checkout: { plan: ApiPremiumPlan; from: string | null }): Promise<{ url: string }> {
  return api.post<{ url: string }>("/premium/checkout", checkout);
}

/** Counts one arrival by a link we posted. It says nothing else about the visitor. */
export function sendLinkVisit(from: string): Promise<void> {
  return api.post<void>("/premium/visits", { from });
}

export function fetchPremiumBilling(): Promise<ApiPremiumBillingResponse> {
  return api.get<ApiPremiumBillingResponse>("/premium/billing");
}

export function openBillingPortal(): Promise<{ url: string }> {
  return api.post<{ url: string }>("/premium/billing/portal");
}

/** Stops the plan at the end of the time already paid for, and answers with the billing as it is then. */
export function cancelPremiumPlan(plan: ApiPremiumPlan): Promise<ApiPremiumBillingResponse> {
  return api.post<ApiPremiumBillingResponse>("/premium/billing/cancel", { plan });
}

export function resumePremiumPlan(plan: ApiPremiumPlan): Promise<ApiPremiumBillingResponse> {
  return api.post<ApiPremiumBillingResponse>("/premium/billing/resume", { plan });
}

export function fetchPremiumApiKeys(): Promise<ApiPremiumApiKey[]> {
  return api.get<ApiPremiumApiKey[]>("/premium/api-keys");
}

/** The only answer that ever holds the whole key. */
export function createPremiumApiKey(): Promise<ApiPremiumApiKeyCreated> {
  return api.post<ApiPremiumApiKeyCreated>("/premium/api-keys");
}

export function deletePremiumApiKey(id: string): Promise<void> {
  return api.delete<void>(`/premium/api-keys/${id}`);
}
