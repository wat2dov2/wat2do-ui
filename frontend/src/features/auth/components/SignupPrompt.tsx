import { lazy, Suspense, useEffect } from "react";
import { useAuthReady } from "@/app/client-providers";
import { useAuthState, useSessionKnown } from "@/features/auth/hooks/useAuthState";
import {
  addScrolledDown,
  isAutomatedBrowser,
  scrolledFarEnough,
  signupPromptOpens,
  signupPromptWatchesScrollOn,
} from "@/features/auth/lib/signupPrompt";
import { signupPromptDismissed, useSignupPromptStore } from "@/features/auth/store/signupPrompt.store";
import { MAIN_CONTENT_SCROLL_ROOT_SELECTOR } from "@/shared/constants/ui";

/** Loaded only once something opens the popup, so page loads never carry it. */
const SignupPromptDialog = lazy(() =>
  import("@/features/auth/components/SignupPromptDialog").then((module) => ({
    default: module.SignupPromptDialog,
  })),
);

/** How far this tab has scrolled down the lists so far, across them. */
let scrolledPx = 0;

/**
 * Opens the popup once a signed-out visitor has scrolled down the events,
 * clubs or positions list `SIGNUP_PROMPT_SCROLL_VIEWPORTS` screens in all,
 * unless they dismissed it before.
 */
function useScrollSignupPrompt(pathname: string, watching: boolean) {
  const open = useSignupPromptStore((state) => state.open);
  useEffect(() => {
    if (!watching || !signupPromptWatchesScrollOn(pathname)) return;
    if (!signupPromptOpens("scroll", signupPromptDismissed())) return;
    const root = document.querySelector<HTMLElement>(MAIN_CONTENT_SCROLL_ROOT_SELECTOR);
    if (!root) return;
    let lastTop = root.scrollTop;
    const onScroll = () => {
      scrolledPx = addScrolledDown(scrolledPx, lastTop, root.scrollTop);
      lastTop = root.scrollTop;
      if (!scrolledFarEnough(scrolledPx, root.clientHeight)) return;
      root.removeEventListener("scroll", onScroll);
      if (useSignupPromptStore.getState().prompt || signupPromptDismissed()) return;
      open({ reason: "scroll" });
    };
    root.addEventListener("scroll", onScroll, { passive: true });
    return () => root.removeEventListener("scroll", onScroll);
  }, [open, pathname, watching]);
}

/**
 * The dismissible sign-up popup (Tony, 2026-12-01), opened for a signed-out
 * visitor by actions that need an account (`useAccountAction`), by Add to
 * calendar (`useSignupPrompt`) and by scrolling far down a list. Never for a
 * signed-in visitor or a bot.
 */
export function SignupPrompt({ pathname }: { pathname: string }) {
  const sessionKnown = useSessionKnown();
  const authReady = useAuthReady();
  const { isAuthenticated } = useAuthState();
  const prompt = useSignupPromptStore((state) => state.prompt);
  const settle = useSignupPromptStore((state) => state.settle);
  const signedOut = sessionKnown && authReady && !isAuthenticated;
  const watching = signedOut && typeof window !== "undefined" && !isAutomatedBrowser(window.navigator);
  useScrollSignupPrompt(pathname, watching);

  // Signed in some other way meanwhile (another tab): it closes, and what they asked for goes ahead.
  useEffect(() => {
    if (prompt && isAuthenticated) settle(true);
  }, [isAuthenticated, prompt, settle]);

  return prompt && !isAuthenticated ? (
    <Suspense fallback={null}>
      <SignupPromptDialog onSettled={settle} />
    </Suspense>
  ) : null;
}
