"use client";

import { lazy, Suspense } from "react";
import { usePathname } from "next/navigation";
import { ClubPanelEventTicketsLoading } from "@/features/club-panel/components/ClubPanelEventHeader";
import { CLUB_DETAILS_SKELETON_END_ID, ClubDetailsSkeleton } from "@/features/clubs/components/ClubDetailsSkeleton";
import { ROUTES } from "@/shared/constants/routes";
import { Container } from "@/shared/layout/container";
import { LoadingPage, PageShellLoading } from "@/shared/ui/loading-page";
import { FirstPaintWaitsFor } from "@/shared/ui/parsed-before-paint";
import { PAGE_SHELLS } from "@/shared/constants/pageShells";

/*
 * Whole-page loading states for pages few visits start from. They are the
 * real pages (or their own skeletons) and carry those pages' code, so they
 * load on demand instead of riding along in every route's first download.
 */
const AboutPage = lazy(() =>
  import("@/features/contact/pages/AboutPage").then((module) => ({ default: module.AboutPage })),
);
const LandingPage = lazy(() =>
  import("@/features/landing/pages/LandingPage").then((module) => ({ default: module.LandingPage })),
);
const ProfilePageLoading = lazy(() =>
  import("@/features/profile/pages/ProfilePage").then((module) => ({ default: module.ProfilePageLoading })),
);
const OnboardingLoading = lazy(() =>
  import("@/features/onboarding/components/OnboardingLoading").then((module) => ({ default: module.OnboardingLoading })),
);
const LoginLoading = lazy(async () => {
  const [{ AuthEntryPage }, { AuthHeroPanel }] = await Promise.all([
    import("@/features/auth/pages/AuthEntryPage"),
    import("@/features/auth/components/AuthHeroPanel"),
  ]);
  return {
    default: function LoginLoadingState() {
      return <AuthEntryPage isPending preview={<AuthHeroPanel isLoading />} />;
    },
  };
});
/**
 * Shared by native route streaming, lazy route chunks, and auth gates.
 * The events, clubs and positions lists and the event page have their own
 * loading files, so their skeletons ship with their routes and are ready
 * before hydration: a lazy skeleton that is still downloading when the page
 * hydrates is dropped and leaves the screen blank. Until their own loading
 * state streams in, this one draws nothing, so nothing appears only to be
 * replaced.
 */
const OWN_LOADING_ROUTE = /^\/(?:events|clubs|positions|events\/\d+)\/?$/;
/**
 * A club page draws its own skeleton here too, the one its loading file draws
 * next, so nothing changes when that one takes over. This state shows first
 * whenever a club page opens from another part of the site (an event's club
 * badge) and in the first paint of a club page opened from a link; drawing
 * nothing there put a blank page between the skeletons.
 */
const CLUB_PAGE_ROUTE = /^\/clubs\/\d+\/?$/;
/** One event's ticket page in the club panel, whose header is known before its data. */
const CLUB_PANEL_EVENT_ROUTE = /^\/club-panel\/events\/(\d+)\/?$/;

export function RouteLoading() {
  const pathname = usePathname();
  if (pathname === ROUTES.LANDING) return <Suspense><LandingPage snapshot={null} /></Suspense>;
  if (pathname === ROUTES.ABOUT) return <Suspense><AboutPage isLoading /></Suspense>;
  if (pathname === ROUTES.LOGIN) return <Suspense><LoginLoading /></Suspense>;
  if (pathname === ROUTES.ONBOARDING) return <Suspense><OnboardingLoading /></Suspense>;
  if (pathname === ROUTES.PROFILE) return <Suspense><ProfilePageLoading /></Suspense>;
  if (CLUB_PAGE_ROUTE.test(pathname)) return <ClubDetailsSkeleton />;
  if (OWN_LOADING_ROUTE.test(pathname)) return null;
  if (pathname in PAGE_SHELLS) return <PageShellLoading route={pathname} />;
  const clubPanelEvent = CLUB_PANEL_EVENT_ROUTE.exec(pathname);
  if (clubPanelEvent) {
    return (
      <Container size="md">
        <ClubPanelEventTicketsLoading eventId={Number(clubPanelEvent[1])} />
      </Container>
    );
  }
  // A page's width belongs to its container, so a loading page never runs edge to edge.
  return <Container><LoadingPage /></Container>;
}

/**
 * Holds a club page's first paint until its skeleton, which the server's first
 * HTML draws here, is parsed whole. The app shell renders it, outside this
 * boundary's fallback, since React leaves a fallback's head elements out of the
 * server's HTML.
 */
export function RouteLoadingFirstPaint() {
  const pathname = usePathname();
  return CLUB_PAGE_ROUTE.test(pathname) ? <FirstPaintWaitsFor id={CLUB_DETAILS_SKELETON_END_ID} /> : null;
}
