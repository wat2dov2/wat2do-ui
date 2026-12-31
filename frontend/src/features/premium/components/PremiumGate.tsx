"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SessionView } from "@/features/auth/components/SessionView";
import type { ApiPremiumResponse } from "@/shared/generated";
import { usePremiumOffer } from "@/features/premium/hooks/usePremium";
import { CAREER_TIER_OPEN } from "@/features/premium/lib/tierSwitch";
import { EmptyState } from "@/shared/feedback";
import { LoadingButton } from "@/shared/ui/loading-button";

export interface PremiumPageProps {
  /** The site's not-found page, which whoever the tier is not open to gets. */
  notFound: ReactNode;
  /** The tier as somebody signed out sees it, read for the page's own HTML; null while the tier is closed. */
  strangersOffer: ApiPremiumResponse | null;
}

interface PremiumGateProps extends PremiumPageProps {
  title: string;
  children: (offer: ApiPremiumResponse) => ReactNode;
}

function OfferGate({ notFound, strangersOffer, title, children }: PremiumGateProps) {
  const { t } = useTranslation();
  const { offer, hidden, failed, retry, retrying } = usePremiumOffer({ strangersOffer });
  const shownTitle = offer ? title : null;
  useEffect(() => {
    if (shownTitle) document.title = shownTitle;
  }, [shownTitle]);
  if (offer) return children(offer);
  if (hidden) return notFound;
  if (failed) {
    return (
      <EmptyState
        role="alert"
        title={t("errorBoundary.title")}
        action={<LoadingButton variant="outline" isLoading={retrying} onClick={retry}>{t("common.tryAgain")}</LoadingButton>}
      />
    );
  }
  // Nothing yet: until the server answers, the page may not say what it is.
  return null;
}

/**
 * The career tier's pages, for whoever it is open to. CloudFront keeps every
 * page's HTML without looking at who asked for it, so the server cannot tell
 * visitors apart and, while the tier is closed, its HTML says nothing about it.
 * The browser decides: a visitor without an offer gets the not-found page.
 */
export function PremiumGate(props: PremiumGateProps) {
  return (
    <SessionView
      signedOut={CAREER_TIER_OPEN ? <OfferGate {...props} /> : props.notFound}
      signedIn={<OfferGate {...props} />}
    />
  );
}
