import { useEffect, useSyncExternalStore } from "react";
import { usePathname } from "next/navigation";
import { useAuthReady } from "@/app/client-providers";
import { useAuthState, useSessionKnown } from "@/features/auth/hooks/useAuthState";
import {
  addBrowsingTime,
  isAutomatedBrowser,
  signupPromptAllowedOn,
} from "@/features/auth/lib/signupPrompt";
import { controlBox } from "@/shared/config/controlBox";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { StorageService } from "@/shared/services/storageService";

const TICK_MS = 1000;
const listeners = new Set<() => void>();

function storedBrowsingMs(): number {
  const stored = StorageService.getItem<unknown>(STORAGE_KEYS.SIGNUP_PROMPT_BROWSED_MS, 0);
  return typeof stored === "number" && Number.isFinite(stored) ? stored : 0;
}

function storeBrowsingMs(browsedMs: number): void {
  StorageService.setItem(STORAGE_KEYS.SIGNUP_PROMPT_BROWSED_MS, browsedMs);
  for (const listener of listeners) listener();
}

/** This tab's own writes, and another tab's through the `storage` event. */
function subscribe(onChange: () => void): () => void {
  listeners.add(onChange);
  window.addEventListener("storage", onChange);
  return () => {
    listeners.delete(onChange);
    window.removeEventListener("storage", onChange);
  };
}

const browsedEnough = () => storedBrowsingMs() >= controlBox.signupPrompt.browseMs;

/**
 * Whether the sign-up prompt covers the page: once a signed-out visitor has
 * had the site on screen for `signup_prompt.json` `browse_seconds` in all.
 * The time is kept in the browser, so a reload or another tab carries on
 * where it was, and a visitor past it sees the prompt as soon as a page opens,
 * until they sign in. Only seconds the page is visible count.
 */
export function useSignupPromptDue(): boolean {
  const sessionKnown = useSessionKnown();
  const authReady = useAuthReady();
  const { isAuthenticated } = useAuthState();
  const pathname = usePathname();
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

  return counting && due && signupPromptAllowedOn(pathname);
}
