import { useCallback, useEffect, useRef, useState } from "react";
import { keepPreviousData, skipToken, useInfiniteQuery, useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useSearchParams } from "next/navigation";
import { useTranslation } from "react-i18next";
import { useAuthReady } from "@/app/client-providers";
import { fetchProfileAPI } from "@/features/auth/api/auth.api";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { usePreviewAccount } from "@/features/auth/hooks/usePreviewAccount";
import { useAccountAction } from "@/features/auth/hooks/useSignupPrompt";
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
  sendLinkVisit,
  startPremiumCheckout,
  type CareerFilters,
  type CareerPage,
} from "@/features/premium/api/premium.api";
import { keepLinkCode, keptLinkCode, readLinkCode } from "@/features/premium/lib/linkCode";
import { CAREER_TIER_OPEN } from "@/features/premium/lib/tierSwitch";
import { useCareerChoiceStore } from "@/features/premium/store/careerChoice.store";
import { QP } from "@/shared/constants/queryParams";
import type { ApiPremiumPlan, ApiPremiumResponse } from "@/shared/generated";
import { toast } from "@/shared/hooks/use-toast";
import { queryKeys } from "@/shared/lib/queryKeys";
import { getApiErrorMessage, isApiError } from "@/shared/services/apiClient";
import { useCookieChoice } from "@/shared/store/cookieChoice.store";
import { dropQueryParam } from "@/shared/utils/url";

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
 * Whether the tier is there for whoever is looking: for everybody once it is
 * open, until then for the preview account alone. Null while that is not known.
 */
export function useCareerTierShown(): boolean | null {
  const preview = usePreviewAccount();
  return CAREER_TIER_OPEN || preview;
}

/**
 * The career tier as the visitor sees it. While it is closed only the preview
 * account's browser ever asks, and the server answers 404 to everybody else.
 * It asks once the sign-in is renewed: a page load starts without a token, and
 * to a request without one the server answers as to a stranger.
 * `hidden` is true once it is certain the visitor has none.
 */
export function usePremiumOffer({ poll = false, strangersOffer = null }: {
  poll?: boolean;
  /** What the page's own HTML already shows somebody signed out. */
  strangersOffer?: ApiPremiumResponse | null;
} = {}) {
  const shown = useCareerTierShown();
  const authReady = useAuthReady();
  const { userId } = useAuthState();
  const query = useQuery({
    queryKey: queryKeys.premium.offer(userId ?? ""),
    queryFn: shown && authReady ? fetchPremiumOffer : skipToken,
    initialData: userId === null ? strangersOffer ?? undefined : undefined,
    retry: retryUnlessMissing,
    refetchInterval: poll ? JOIN_POLL_MS : false,
  });
  return {
    offer: query.data,
    hidden: shown === false || isMissing(query.error),
    failed: query.isError && !isMissing(query.error),
    retry: () => void query.refetch(),
    retrying: query.isRefetching,
  };
}

/** Signing in draws the page afresh, which is no second arrival. */
let arrivalCounted = false;

/**
 * Counts an arrival by a link we posted (`?from=lsat-discord`) once, and
 * remembers the first one for 30 days. The code only measures which links work,
 * so a browser that has not accepted optional cookies keeps it in the address alone.
 */
export function useLinkVisit() {
  const code = readLinkCode(useSearchParams().get(QP.FROM));
  const mayKeep = useCookieChoice() === "accepted";
  useEffect(() => {
    if (!code || arrivalCounted || keptLinkCode() !== null) return;
    arrivalCounted = true;
    // A visit nobody counted is no reason to bother the visitor.
    void sendLinkVisit(code).catch(() => undefined);
  }, [code]);
  useEffect(() => {
    if (mayKeep && code && keptLinkCode() === null) keepLinkCode(code);
  }, [code, mayKeep]);
}

/** Says once that nothing was paid, back from Stripe's page without a payment (`?unpaid=1`). */
export function useUnpaidNotice() {
  const { t } = useTranslation();
  const unpaid = useSearchParams().get(QP.UNPAID) === "1";
  useEffect(() => {
    if (!unpaid) return;
    toast({ description: t("premium.joined.unpaid") });
    dropQueryParam(QP.UNPAID);
  }, [unpaid, t]);
}

export type JoinState = "none" | "waiting" | "late" | "joined";

/**
 * Back from Stripe (`?joined=1`), the plan shows up as soon as Stripe has told
 * the server. Until then the page keeps asking, and says so when it takes long.
 * The address is tidied once the plan is there, `joined` stays, and the menu
 * and the settings learn of the plan from the account's own record.
 */
export function useJoinState(hasPlan: boolean): JoinState {
  const searchParams = useSearchParams();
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
    if (!tidy) return;
    dropQueryParam(QP.JOINED);
    void fetchProfileAPI().catch((error: unknown) => console.error("Profile not refreshed after joining:", error));
  }, [tidy]);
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
  const queryClient = useQueryClient();
  const { userId } = useAuthState();
  return useInfiniteQuery({
    queryKey: queryKeys.premium.list(kind, access, filters),
    queryFn: async ({ pageParam }) => {
      const page = await fetchPage(filters, pageParam);
      // Their plan ended while the page was open: asking again turns it into the offer.
      if (access === "member" && page.locked) {
        void queryClient.invalidateQueries({ queryKey: queryKeys.premium.offer(userId ?? "") });
      }
      // What the page was asked for, which the list on screen can lag behind (`placeholderData`).
      return { ...page, topic: filters.topic };
    },
    initialPageParam: 1,
    getNextPageParam: (last) => (last.locked || last.page >= last.total_pages ? undefined : last.page + 1),
    // Someone choosing between the fields keeps the last list until the next one is there.
    placeholderData: access === "none" ? keepPreviousData : undefined,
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

/**
 * Sends the browser to Stripe. `leaving` stays true after the answer: the page
 * is already on its way out. A second press counts from the first one on, not
 * from when the button is next drawn, so a double click starts one payment.
 */
function useStripeRedirect<T>(start: (input: T) => Promise<{ url: string }>) {
  const onError = useErrorToast();
  const started = useRef(false);
  const { mutate, isPending, isSuccess, reset } = useMutation({
    mutationFn: start,
    onSuccess: ({ url }) => window.location.assign(url),
    onError: (error) => {
      started.current = false;
      onError(error);
    },
  });
  // The browser's Back from Stripe can bring back this very page, which must not still be leaving.
  useEffect(() => {
    const onReturn = (event: PageTransitionEvent) => {
      if (!event.persisted) return;
      started.current = false;
      reset();
    };
    window.addEventListener("pageshow", onReturn);
    return () => window.removeEventListener("pageshow", onReturn);
  }, [reset]);
  const leave = useCallback((input: T) => {
    if (started.current) return;
    started.current = true;
    mutate(input);
  }, [mutate]);
  return { leave, leaving: isPending || isSuccess };
}

/** Goes on to pay for a plan; `leaving` once the browser is on its way. */
export interface Join {
  join: () => void;
  leaving: boolean;
}

/**
 * Joining a plan, whichever button on the page is pressed. Somebody signed out
 * is asked for an account first, and goes on to the payment by itself once they
 * have one: here, or on this page again from Google or an emailed link.
 */
export function useJoin(plan: ApiPremiumPlan, hasPlan: boolean): Join {
  const { userId } = useAuthState();
  const pickPlan = useCareerChoiceStore((state) => state.setPlan);
  const { leave, leaving } = useStripeRedirect(startPremiumCheckout);
  const named = readLinkCode(useSearchParams().get(QP.FROM));
  const pay = (chosen: ApiPremiumPlan) => leave({ plan: chosen, from: keptLinkCode() ?? named });
  const ask = useAccountAction(
    { kind: "joinPlan", plan },
    {
      // Until the account itself is there, `hasPlan` is still what a stranger has.
      ready: userId !== null,
      isDone: () => hasPlan,
      resume: ({ plan: asked }) => {
        // The page is new when they come back from Google; its buttons name what is being paid for.
        if (asked !== "company") pickPlan(asked);
        pay(asked);
      },
    },
  );
  return { join: () => ask(() => pay(plan)), leaving };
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
