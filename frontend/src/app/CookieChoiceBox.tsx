"use client";

import { useEffect } from "react";
import { useTranslation } from "react-i18next";

import { useAuthState, useSessionKnown } from "@/features/auth/hooks/useAuthState";
import { isAutomatedBrowser } from "@/features/auth/lib/signupPrompt";
import { ROUTES } from "@/shared/constants/routes";
import {
  rereadCookieChoice,
  setCookieChoice,
  useCookieChoice,
} from "@/shared/store/cookieChoice.store";
import { Button } from "@/shared/ui/button";
import { Link } from "@/shared/ui/link";

/**
 * Asks whether optional cookies are fine, in the bottom-left corner (the whole
 * width of a phone), under dialogs and sheets. It stays on every page, the
 * sign-in page included, until the visitor answers, here or in the data policy,
 * or signs in (Tony, 2026-12-31). Signing in is no yes, so optional cookies
 * stay off for a member who never answered. Both answers are one press and the
 * same size. Bots and automated browsers are never asked, so they never accept
 * either.
 */
export function CookieChoiceBox() {
  const { t } = useTranslation();
  const known = useSessionKnown();
  const { isAuthenticated } = useAuthState();
  const choice = useCookieChoice();
  // Google Analytics in a tab left open would write its cookies again after a no given in another one.
  useEffect(() => {
    document.addEventListener("visibilitychange", rereadCookieChoice);
    return () => document.removeEventListener("visibilitychange", rereadCookieChoice);
  }, []);
  const unanswered = known && !isAuthenticated && choice === null;
  if (!unanswered || isAutomatedBrowser(window.navigator)) return null;

  return (
    <section
      aria-label={t("cookieChoice.label")}
      data-slot="cookie-choice"
      // On a phone it covers the back-to-top button's corner.
      data-hides-back-to-top=""
      className="fixed inset-x-3 bottom-[calc(--spacing(3)+env(safe-area-inset-bottom))] z-40 space-y-3.5 rounded-[20px] border border-border bg-surface p-4 text-sm text-foreground shadow-lg animate-in fade-in-0 slide-in-from-bottom-4 duration-(--motion-slow) sm:end-auto sm:bottom-5 sm:start-5 sm:w-100 sm:p-5"
    >
      <p className="leading-relaxed">
        {t("cookieChoice.message")}{" "}
        <Link
          variant="navigation"
          href={`${ROUTES.DATA_POLICY}#cookies`}
          className="underline underline-offset-4"
        >
          {t("cookieChoice.policy")}
        </Link>
      </p>
      <div className="grid grid-cols-2 gap-2 sm:ms-auto sm:w-fit">
        <Button variant="outline" onClick={() => setCookieChoice("rejected")}>
          {t("cookieChoice.reject")}
        </Button>
        <Button onClick={() => setCookieChoice("accepted")}>{t("cookieChoice.accept")}</Button>
      </div>
    </section>
  );
}
