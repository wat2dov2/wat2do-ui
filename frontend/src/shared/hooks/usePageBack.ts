import { useTranslation } from "react-i18next";
import { ROUTES } from "@/shared/constants/routes";
import { usePageVisitsStore } from "@/shared/store/pageVisits.store";

/** A page's back link: where it goes and what it says. */
export interface PageBack {
  href: string;
  label: string;
}

/**
 * The profile page the visitor came from (with its tab, `/profile?tab=clubs`),
 * or null when they came from anywhere else or opened this page directly.
 */
export function profileOrigin(previous: string | null): string | null {
  if (!previous) return null;
  const { pathname } = new URL(previous, "http://origin.invalid");
  return pathname === ROUTES.PROFILE ? previous : null;
}

/**
 * The back link of a page opened from a list: back to the visitor's profile
 * when they came from it, otherwise `fallback` (the page's own list).
 */
export function usePageBack(fallback: PageBack): PageBack {
  const { t } = useTranslation();
  const profile = usePageVisitsStore((state) => profileOrigin(state.previous));
  return profile ? { href: profile, label: t("profile.backToProfile") } : fallback;
}
