import { useCallback, useEffect, useLayoutEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { useAuthState } from "@/features/auth/hooks/useAuthState";
import { accountActionTarget, type AccountAction } from "@/features/auth/lib/accountActions";
import { isAutomatedBrowser, signupPromptOpens } from "@/features/auth/lib/signupPrompt";
import {
  pageToRestore,
  registerPageSnapshot,
  rememberPendingAction,
  resumePendingAction,
  signupPromptDismissed,
  useSignupPromptStore,
} from "@/features/auth/store/signupPrompt.store";

/**
 * Add to calendar suggests an account with the dismissible sign-up popup: it
 * opens unless it was dismissed before, and the calendar opens either way
 * once it closes.
 */
export function useSignupPrompt() {
  const { isAuthenticated } = useAuthState();
  const open = useSignupPromptStore((state) => state.open);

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
      window.setTimeout(() => open({ reason, onClosed: action }), 0);
    },
    [isAuthenticated, open],
  );

  return { suggestAccount };
}

interface AccountActionOptions<A extends AccountAction> {
  /** The control knows the visitor's state (their saved ids, their tickets), so it can tell what is done. */
  ready: boolean;
  /** Whether what was asked is already done for this account (saved on another device). */
  isDone: (asked: A) => boolean;
  /** Carries out what was asked, through the control's own path, with its usual success and error. */
  resume: (asked: A) => void;
}

/**
 * A control whose action needs an account (Save, Notify me, Follow). Signed
 * in, a press just runs. Signed out, the sign-up popup opens and the action is
 * kept with this page until they sign in; then this control carries it out
 * once, here or on the page they come back to from Google, an emailed link or
 * a reload (the page puts back what it had open with `useRestoreAfterSignIn`).
 *
 * Returns `request(run)` for the press. A form that signs in inside the
 * control (an email typed into the Notify me card) passes the same `action`
 * to `EmailOtpForm`'s `pendingAction` instead of running it itself.
 */
export function useAccountAction<A extends AccountAction>(action: A, options: AccountActionOptions<A>) {
  const { isAuthenticated } = useAuthState();
  const open = useSignupPromptStore((state) => state.open);
  const latest = useRef({ action, options });
  useLayoutEffect(() => {
    latest.current = { action, options };
  });
  const { ready } = options;
  const target = accountActionTarget(action);

  useEffect(() => {
    if (!isAuthenticated || !ready) return;
    resumePendingAction(latest.current.action, latest.current.options);
  }, [isAuthenticated, ready, target]);

  return useCallback(
    (run: () => void) => {
      if (isAuthenticated) {
        run();
        return;
      }
      rememberPendingAction(latest.current.action);
      open({ reason: "account" });
    },
    [isAuthenticated, open],
  );
}

/**
 * A part of a page that keeps what it has open outside its URL (the event
 * drawer, the filters). An action asked on the page carries `snapshot()`, and
 * when the visitor comes back to this page signed in to finish it, `restore`
 * gets it back (unchecked: it was read from browser storage) before the
 * action's control, inside what it reopens, carries the action out.
 */
export function useRestoreAfterSignIn(name: string, snapshot: () => unknown, restore: (saved: unknown) => void) {
  const pathname = usePathname();
  const { isAuthenticated } = useAuthState();
  const latest = useRef({ snapshot, restore });
  useLayoutEffect(() => {
    latest.current = { snapshot, restore };
  });

  useEffect(() => registerPageSnapshot(name, () => latest.current.snapshot()), [name]);

  // A layout effect, so it reopens the drawer before the controls inside it look for their action.
  useLayoutEffect(() => {
    if (!isAuthenticated) return;
    const saved = pageToRestore(name, pathname);
    if (saved !== undefined) latest.current.restore(saved);
  }, [isAuthenticated, name, pathname]);
}

/** `useRestoreAfterSignIn` for a part that shows one item at a time in a drawer: it opens that item again. */
export function useRestoreDrawerAfterSignIn(name: string, openId: number | null, open: (id: number) => void) {
  useRestoreAfterSignIn(name, () => openId, (saved) => {
    if (Number.isSafeInteger(saved) && (saved as number) > 0) open(saved as number);
  });
}
