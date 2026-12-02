import { useCallback } from "react";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { isAutomatedBrowser, signupPromptOpens } from "@/features/auth/lib/signupPrompt";
import { signupPromptDismissed, useSignupPromptStore } from "@/features/auth/store/signupPrompt.store";

/**
 * The controls that ask a signed-out visitor for an account with the
 * dismissible sign-up popup, instead of sending them to the login page.
 *
 * - `requireAccount(reason, action)`: Save and Going. A signed-in visitor's
 *   action runs at once; anyone else gets the popup every time, and the action
 *   runs once they sign in through it.
 * - `suggestAccount(reason, action)`: Add to calendar. The popup opens unless
 *   it was dismissed before; the action runs either way once it closes.
 */
export function useSignupPrompt() {
  const { isAuthenticated } = useAuthState();
  const open = useSignupPromptStore((state) => state.open);

  const requireAccount = useCallback(
    (reason: "save" | "going", action: () => void) => {
      if (isAuthenticated) {
        action();
        return;
      }
      open({ reason, onSignedIn: action });
    },
    [isAuthenticated, open],
  );

  const suggestAccount = useCallback(
    (reason: "calendar", action: () => void) => {
      if (
        isAuthenticated ||
        isAutomatedBrowser(window.navigator) ||
        !signupPromptOpens(reason, signupPromptDismissed())
      ) {
        action();
        return;
      }
      // After the menu that asked has closed, so the two never fight over focus.
      window.setTimeout(() => open({ reason, onSignedIn: action, onDismissed: action }), 0);
    },
    [isAuthenticated, open],
  );

  return { requireAccount, suggestAccount };
}
