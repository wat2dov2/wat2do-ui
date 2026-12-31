"use client";

import "@/app/english-locale";
import { createContext, lazy, Suspense, useContext, useEffect, useState, useSyncExternalStore, type ReactNode } from "react";
import { Direction } from "radix-ui";
import { I18nextProvider } from "react-i18next";
import i18n, { englishI18n, getStoredLanguage } from "@/shared/lib/i18n";
import { loadLanguage } from "@/shared/lib/loadLanguage";
import ErrorBoundary from "@/app/ErrorBoundary";
import {
  fetchProfileAPI,
  getSessionEmail,
  getUserProfile,
  initializeAuth,
} from "@/features/auth/api/auth.api";
import { AUTH_STATE_REFRESH_EVENT } from "@/features/auth/api/userRepository";
import { setOnAfterRefresh } from "@/shared/services/apiClient";
import { appConstantsQueryOptions } from "@/shared/api/metaApi";
import { TooltipProvider } from "@/shared/ui/tooltip";
import { QueryClientProvider } from "@tanstack/react-query";
import { getQueryClient } from "@/shared/lib/queryClient";
import { queryKeys } from "@/shared/lib/queryKeys";
import type { SchoolSummary } from "@/shared/api/schools.api";
import { getLanguageByCode } from "@/shared/constants/languages";
import { DEFAULT_SCHOOL } from "@/shared/constants/schools";
import { registerBuildingTable, type CampusBuilding } from "@/shared/lib/campusBuildings";
import { ServerClockContext } from "@/shared/hooks/usePageClock";
import { NavigationProgress } from "@/shared/ui/navigation-progress";

const DevClickToComponent =
  process.env.NODE_ENV === "development"
    ? lazy(() =>
        import("click-to-react-component").then((module) => ({
          default: module.ClickToComponent,
        })),
      )
    : null;

/**
 * Whether the auth bootstrap has finished.
 *
 * Nothing waits on the language load any more: English is registered
 * synchronously by `english-locale.ts`, so pages render their real content on
 * the first paint and other languages swap in over it.
 */
const AuthReadyContext = createContext(false);
const RequestSchoolContext = createContext(DEFAULT_SCHOOL);

setOnAfterRefresh(() => {
  fetchProfileAPI().catch((err) =>
    console.error("Post-refresh profile fetch failed:", err),
  );
});

async function bootstrapAuth(): Promise<boolean> {
  try {
    const ok = await Promise.race([
      initializeAuth(),
      new Promise<boolean>((_, reject) =>
        setTimeout(() => reject(new Error("initializeAuth timed out")), 10000),
      ),
    ]);
    if (ok) {
      window.dispatchEvent(new Event("auth-user-login"));
    }
    return ok;
  } catch (err) {
    console.error("Auth initialization failed or timed out, continuing without session:", err);
    return false;
  }
}

export function useAuthReady() {
  return useContext(AuthReadyContext);
}

/** School resolved from the request host, stable across SSR and hydration. */
export function useRequestSchool() {
  return useContext(RequestSchoolContext);
}

function subscribeToLanguage(onChange: () => void) {
  i18n.on("languageChanged", onChange);
  return () => { i18n.off("languageChanged", onChange); };
}
const pageLanguage = () => i18n.language;

interface ClientProvidersProps {
  children: ReactNode;
  initialSchool: string;
  initialSchools?: SchoolSummary[];
  /** The request school's building table (null when it has none), for the location filter and the campus map. */
  initialBuildings: readonly CampusBuilding[] | null;
  /** When the server drew this HTML, which `usePageClock` stands at until the page hydrates. */
  renderedAtMs: number;
}

export function ClientProviders({
  children,
  initialSchool,
  initialSchools,
  initialBuildings,
  renderedAtMs,
}: ClientProvidersProps) {
  const [authReady, setAuthReady] = useState(false);
  const [serverClock] = useState(() => () => renderedAtMs);
  // The page's content arrives after the shell and can hydrate once the reader's
  // language is on. Told of the switch by context, React never hydrates the
  // server's English as another language (error #418).
  const language = useSyncExternalStore(subscribeToLanguage, pageLanguage, () => "en");
  const translations = language === "en" ? englishI18n : i18n;
  const [queryClient] = useState(() => {
    // What the server rendered the page with, known before anything below renders.
    registerBuildingTable(initialSchool, initialBuildings);
    const client = getQueryClient();
    if (initialSchools && !client.getQueryData(queryKeys.schools.directory())) {
      client.setQueryData(queryKeys.schools.directory(), initialSchools);
    }
    return client;
  });

  useEffect(() => {
    let sessionEmail = getSessionEmail();
    let sessionUserId = getUserProfile()?.id ?? null;
    const handleLogin = () => {
      void queryClient.invalidateQueries({ queryKey: queryKeys.user.all });
    };
    const handleLogout = () => {
      queryClient.removeQueries({ queryKey: queryKeys.user.all });
      queryClient.removeQueries({ queryKey: queryKeys.admin.all });
      queryClient.removeQueries({ queryKey: queryKeys.goingEvents.all });
      queryClient.removeQueries({ queryKey: queryKeys.savedEvents.all });
      queryClient.removeQueries({ queryKey: queryKeys.notifications.all });
      queryClient.removeQueries({ queryKey: queryKeys.tickets.all });
      queryClient.removeQueries({ queryKey: queryKeys.premium.all });
      queryClient.removeQueries({
        queryKey: queryKeys.notificationPreferences.all,
      });
      queryClient.removeQueries({ queryKey: queryKeys.posters.all });
      queryClient.removeQueries({ queryKey: queryKeys.posterPayouts.all });
      queryClient.removeQueries({ queryKey: queryKeys.scans.all });
    };
    const handleIdentityChange = () => {
      const nextEmail = getSessionEmail();
      const nextUserId = getUserProfile()?.id ?? null;
      if (nextEmail !== sessionEmail || nextUserId !== sessionUserId) {
        handleLogout();
        sessionEmail = nextEmail;
        sessionUserId = nextUserId;
      }
    };
    window.addEventListener("auth-user-login", handleLogin);
    window.addEventListener("auth-user-logout", handleLogout);
    window.addEventListener(AUTH_STATE_REFRESH_EVENT, handleIdentityChange);
    window.addEventListener("storage", handleIdentityChange);
    return () => {
      window.removeEventListener("auth-user-login", handleLogin);
      window.removeEventListener("auth-user-logout", handleLogout);
      window.removeEventListener(AUTH_STATE_REFRESH_EVENT, handleIdentityChange);
      window.removeEventListener("storage", handleIdentityChange);
    };
  }, [queryClient]);

  useEffect(() => {
    async function initLanguage() {
      try {
        const initialLang = getStoredLanguage(initialSchools?.find((school) => school.slug === initialSchool)?.language ?? "en");
        // Switching always announces a change, which re-renders every
        // translated component right after hydration; skip it when the page
        // is already in this language.
        if (i18n.language === initialLang && document.documentElement.lang === initialLang) return;
        await loadLanguage(initialLang);
        await i18n.changeLanguage(initialLang);
      } catch (err) {
        console.error("Language initialization failed, falling back to English:", err);
        await i18n.changeLanguage("en");
      }
    }

    void initLanguage();
  }, [initialSchool, initialSchools]);

  // Not chained behind the language load: restoring the session is a network
  // round trip, and every millisecond it waits is a millisecond the UI is
  // guessing about the signed-in state. They are unrelated, so they race.
  useEffect(() => {
    void queryClient.prefetchQuery(appConstantsQueryOptions());
    let cancelled = false;
    void bootstrapAuth().then(() => {
      if (!cancelled) {
        setAuthReady(true);
      }
    });

    return () => {
      cancelled = true;
    };
  }, [queryClient]);

  return (
    <QueryClientProvider client={queryClient}>
      <ErrorBoundary>
        <TooltipProvider>
          <RequestSchoolContext.Provider value={initialSchool}>
            <AuthReadyContext.Provider value={authReady}>
              <Suspense fallback={null}>
                <NavigationProgress />
              </Suspense>
              {DevClickToComponent ? (
                <Suspense fallback={null}>
                  <DevClickToComponent />
                </Suspense>
              ) : null}
              <ServerClockContext.Provider value={serverClock}>
                <I18nextProvider i18n={translations}>
                  {/* Radix takes every part it draws (menus, selects, tabs and what is in them) for left-to-right unless told. */}
                  <Direction.Provider dir={getLanguageByCode(language)?.direction ?? "ltr"}>{children}</Direction.Provider>
                </I18nextProvider>
              </ServerClockContext.Provider>
            </AuthReadyContext.Provider>
          </RequestSchoolContext.Provider>
        </TooltipProvider>
      </ErrorBoundary>
    </QueryClientProvider>
  );
}
