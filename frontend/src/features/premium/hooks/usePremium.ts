import { useEffect, useState } from "react";
import { skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useTranslation } from "react-i18next";
import { useAuthReady } from "@/app/client-providers";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { usePreviewAccount } from "@/features/auth/hooks/usePreviewAccount";
import {
  cancelPremiumPlan,
  createPremiumApiKey,
  deletePremiumApiKey,
  fetchCareerEvents,
  fetchCareerPositions,
  fetchDataSample,
  fetchPremiumApiKeys,
  fetchPremiumBilling,
  fetchPremiumOffer,
  openBillingPortal,
  resumePremiumPlan,
  startPremiumCheckout,
  type CareerFilters,
  type CareerPage,
} from "@/features/premium/api/premium.api";
import { QP } from "@/shared/constants/queryParams";
import type { ApiPremiumResponse } from "@/shared/generated";
import { useMutableSearchParams } from "@/shared/hooks";
import { toast } from "@/shared/hooks/use-toast";
import { queryKeys } from "@/shared/lib/queryKeys";
import { getApiErrorMessage, isApiError } from "@/shared/services/apiClient";

// Stripe usually reports a payment within seconds; the page asks this often, for this long.
const JOIN_POLL_MS = 2000;
const JOIN_WAIT_MS = 30_000;

const isMissing = (error: unknown) => isApiError(error) && error.status === 404;

/** A 404 is an answer: this account has no career tier. Anything else is worth another try. */
const retryUnlessMissing = (failures: number, error: unknown) => !isMissing(error) && failures < 3;

function useErrorToast() {
  const { t } = useTranslation();
  return (error: unknown) =>
    toast({ description: getApiErrorMessage(error, t("tickets.errors.generic")), variant: "destructive" });
}

/**
 * The career tier as this account sees it. Only the preview account's browser
 * ever asks for it, and the server answers 404 to every other account too.
 * It asks once the sign-in is renewed: a page load starts without a token, and
 * to a request without one the server says 404 as well.
 * `hidden` is true once it is certain the visitor has none.
 */
export function usePremiumOffer({ poll = false }: { poll?: boolean } = {}) {
  const preview = usePreviewAccount();
  const authReady = useAuthReady();
  const { userId } = useAuthState();
  const query = useQuery({
    queryKey: queryKeys.premium.offer(userId ?? ""),
    queryFn: preview && authReady ? fetchPremiumOffer : skipToken,
    retry: retryUnlessMissing,
    refetchInterval: poll ? JOIN_POLL_MS : false,
  });
  return {
    offer: query.data,
    hidden: preview === false || isMissing(query.error),
    failed: query.isError && !isMissing(query.error),
    retry: () => void query.refetch(),
    retrying: query.isRefetching,
  };
}

export type JoinState = "none" | "waiting" | "late" | "joined";

/**
 * Back from Stripe (`?joined=1`), the plan shows up as soon as Stripe has told
 * the server. Until then the page keeps asking, and says so when it takes long.
 * The address is tidied once the plan is there, and `joined` stays.
 */
export function useJoinState(hasPlan: boolean): JoinState {
  const [searchParams, setSearchParams] = useMutableSearchParams();
  const [arrived] = useState(() => searchParams.get(QP.JOINED) === "1");
  const [late, setLate] = useState(false);
  const waiting = arrived && !hasPlan;
  usePremiumOffer({ poll: waiting && !late });
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setLate(true), JOIN_WAIT_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);
  const tidy = arrived && hasPlan && searchParams.has(QP.JOINED);
  useEffect(() => {
    if (tidy) setSearchParams({}, { replace: true });
  }, [tidy, setSearchParams]);
  if (!arrived) return "none";
  if (hasPlan) return "joined";
  return late ? "late" : "waiting";
}

function useCareerPages<T>(
  kind: "events" | "positions",
  access: ApiPremiumResponse["access"],
  filters: CareerFilters,
  fetchPage: (filters: CareerFilters, page: number) => Promise<CareerPage<T>>,
  enabled: boolean,
) {
  return useInfiniteQuery({
    queryKey: queryKeys.premium.list(kind, access, filters),
    queryFn: ({ pageParam }) => fetchPage(filters, pageParam),
    initialPageParam: 1,
    getNextPageParam: (last) => (last.locked || last.page >= last.total_pages ? undefined : last.page + 1),
    enabled,
  });
}

/** Events or club positions, whichever the reader is on, with the same filters. */
export function useCareerEvents(access: ApiPremiumResponse["access"], filters: CareerFilters, enabled: boolean) {
  return useCareerPages("events", access, filters, fetchCareerEvents, enabled);
}

export function useCareerPositions(access: ApiPremiumResponse["access"], filters: CareerFilters, enabled: boolean) {
  return useCareerPages("positions", access, filters, fetchCareerPositions, enabled);
}

export function useDataSample() {
  return useQuery({ queryKey: queryKeys.premium.dataSample(), queryFn: fetchDataSample });
}

/** Sends the browser to Stripe. `leaving` stays true after the answer: the page is already on its way out. */
function useStripeRedirect<T>(start: (input: T) => Promise<{ url: string }>) {
  const onError = useErrorToast();
  const { mutate, isPending, isSuccess, reset } = useMutation({
    mutationFn: start,
    onSuccess: ({ url }) => window.location.assign(url),
    onError,
  });
  // The browser's Back from Stripe can bring back this very page, which must not still be leaving.
  useEffect(() => {
    const onReturn = (event: PageTransitionEvent) => {
      if (event.persisted) reset();
    };
    window.addEventListener("pageshow", onReturn);
    return () => window.removeEventListener("pageshow", onReturn);
  }, [reset]);
  return { leave: mutate, leaving: isPending || isSuccess };
}

export function usePremiumCheckout() {
  return useStripeRedirect(startPremiumCheckout);
}

export function useBillingPortal() {
  return useStripeRedirect<void>(openBillingPortal);
}

export function usePremiumBilling() {
  return useQuery({ queryKey: queryKeys.premium.billing(), queryFn: fetchPremiumBilling });
}

/** Stops a plan at the end of its paid time, or lets it go on after all. */
export function useChangePlan(action: "cancel" | "resume") {
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  return useMutation({
    mutationFn: action === "cancel" ? cancelPremiumPlan : resumePremiumPlan,
    onSuccess: (billing) => queryClient.setQueryData(queryKeys.premium.billing(), billing),
    onError,
  });
}

export function usePremiumApiKeys() {
  return useQuery({ queryKey: queryKeys.premium.apiKeys(), queryFn: fetchPremiumApiKeys });
}

export function useCreateApiKey() {
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  return useMutation({
    mutationFn: createPremiumApiKey,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.premium.apiKeys() }),
    onError,
  });
}

export function useDeleteApiKey() {
  const queryClient = useQueryClient();
  const onError = useErrorToast();
  return useMutation({
    mutationFn: deletePremiumApiKey,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: queryKeys.premium.apiKeys() }),
    onError,
  });
}
