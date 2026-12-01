import { useEffect, useSyncExternalStore } from "react";
import { useAuthReady } from "@/app/client-providers";
import { useAuthState, useSessionKnown } from "@/features/auth/hooks/useAuthState";
import { addBrowsingTime, isAutomatedBrowser } from "@/features/auth/lib/signupPrompt";
import { controlBox } from "@/shared/config/controlBox";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";

const TICK_MS = 1000;
const COOKIE_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;
const listeners = new Set<() => void>();

function storedBrowsingMs(): number {
  const stored = Number(readCookie(STORAGE_KEYS.SIGNUP_PROMPT_BROWSED_MS));
  return Number.isFinite(stored) ? stored : 0;
}

function storeBrowsingMs(browsedMs: number): void {
  writeSiteCookie(STORAGE_KEYS.SIGNUP_PROMPT_BROWSED_MS, String(browsedMs), COOKIE_MAX_AGE_SECONDS);
  for (const listener of listeners) listener();
}

/** This tab's own writes; another tab's are read on its next tick. */
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  return () => {
    listeners.delete(onChange);
  };
}

const browsedEnough = () => storedBrowsingMs() >= controlBox.signupPrompt.browseMs;

/**
 * Whether the sign-up prompt covers the page: once a signed-out visitor has
 * had the site on screen for `signup_prompt.json` `browse_seconds` in all.
 * The time is kept in a cookie every Wat2Do site shares, so a reload, another
 * tab or another school's subdomain carries on where it was, and a visitor past it sees the prompt as soon as a page opens,
 * until they sign in. Only seconds the page is visible count.
 */
export function useSignupPromptDue(): boolean {
  const sessionKnown = useSessionKnown();
  const authReady = useAuthReady();
  const { isAuthenticated } = useAuthState();
  const due = useSyncExternalStore(subscribe, browsedEnough, () => false);

  const counting =
    sessionKnown &&
    authReady &&
    !isAuthenticated &&
    !isAutomatedBrowser(window.navigator);

  useEffect(() => {
    if (!counting || due) return;
    let lastTick = Date.now();
    const timer = window.setInterval(() => {
      const now = Date.now();
      const elapsed = now - lastTick;
      lastTick = now;
      if (document.visibilityState !== "visible") return;
      // Read again each tick, so tabs open side by side add to one total.
      storeBrowsingMs(addBrowsingTime(storedBrowsingMs(), elapsed, 2 * TICK_MS));
    }, TICK_MS);
    return () => window.clearInterval(timer);
  }, [counting, due]);

  return counting && due;
}
