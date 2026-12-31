"use client";

import { useEffect, type ReactNode } from "react";
import { useTranslation } from "react-i18next";
import { SessionView } from "@/features/auth/components/SessionView";
import type { PremiumOffer } from "@/features/premium/api/premium.api";
import { usePremiumOffer } from "@/features/premium/hooks/usePremium";
import { EmptyState } from "@/shared/feedback";
import { LoadingButton } from "@/shared/ui/loading-button";

interface PremiumGateProps {
  /** The site's not-found page, which everybody but the preview account gets. */
  notFound: ReactNode;
  children: (offer: PremiumOffer) => ReactNode;
}

function SignedInGate({ notFound, children }: PremiumGateProps) {
  const { t } = useTranslation();
  const { offer, hidden, failed, retry, retrying } = usePremiumOffer();
  const title = offer ? t("premium.name") : null;
  useEffect(() => {
    if (title) document.title = `${title} | Wat2Do`;
  }, [title]);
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
  // Nothing yet: until the server answers, not even this account's page may say what it is.
  return null;
}

/**
 * The career tier's pages, for the one account that may see them so far.
 * CloudFront keeps every page's HTML without looking at who asked for it, so
 * the server cannot tell visitors apart and its HTML says nothing about the
 * tier. The browser does: a visitor without an offer gets the not-found page.
 */
export function PremiumGate({ notFound, children }: PremiumGateProps) {
  return (
    <SessionView
      signedOut={notFound}
      signedIn={<SignedInGate notFound={notFound}>{children}</SignedInGate>}
    />
  );
}
