import { create } from "zustand";
import {
  accountActionTarget,
  isPageOfPendingAction,
  readPendingAccountAction,
  type AccountAction,
  type PendingAccountAction,
} from "@/features/auth/lib/accountActions";
import type { SignupPromptReason } from "@/features/auth/lib/signupPrompt";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";
import { StorageService } from "@/shared/services/storageService";

const DISMISSED_MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Whether this browser has dismissed the sign-up popup. Kept in a cookie every
 * Wat2Do site shares, so another school's subdomain or a new tab remembers it.
 */
export function signupPromptDismissed(): boolean {
  return readCookie(STORAGE_KEYS.SIGNUP_PROMPT_DISMISSED) === "1";
}

export function markSignupPromptDismissed(): void {
  writeSiteCookie(STORAGE_KEYS.SIGNUP_PROMPT_DISMISSED, "1", DISMISSED_MAX_AGE_SECONDS);
}

export interface SignupPromptRequest {
  reason: SignupPromptReason;
  /** Runs once it closes, signed in or not: the calendar they asked for. */
  onClosed?: () => void;
}

/** Hands a part of the page's state, kept outside its URL, to an ask made on it. */
type PageSnapshot = () => unknown;

interface SignupPromptState {
  prompt: SignupPromptRequest | null;
  /** The ask this page load made, while it waits; the page is still as they left it. */
  askedHere: PendingAccountAction | null;
  /** Browser storage refused `askedHere` (it keeps nothing), so this page's copy stands in. */
  askedHereUnstored: boolean;
  /** The parts of the page on screen that keep state outside its URL, by name. */
  pageSnapshots: Record<string, PageSnapshot>;
  open: (prompt: SignupPromptRequest) => void;
  /** Closes the popup: signed in, or dismissed (remembered for good, and the ask dropped). */
  settle: (signedIn: boolean) => void;
}

export const useSignupPromptStore = create<SignupPromptState>((set, get) => ({
  prompt: null,
  askedHere: null,
  askedHereUnstored: false,
  pageSnapshots: {},
  open: (prompt) => set({ prompt }),
  settle: (signedIn) => {
    const prompt = get().prompt;
    if (!prompt) return;
    set({ prompt: null });
    if (!signedIn) {
      markSignupPromptDismissed();
      forgetPendingAction();
    }
    prompt.onClosed?.();
  },
}));

/** Lets an ask made on this page carry `snapshot()` back to the page when they return. */
export function registerPageSnapshot(name: string, snapshot: PageSnapshot): () => void {
  useSignupPromptStore.setState((state) => ({ pageSnapshots: { ...state.pageSnapshots, [name]: snapshot } }));
  return () =>
    useSignupPromptStore.setState((state) => ({
      pageSnapshots: Object.fromEntries(Object.entries(state.pageSnapshots).filter(([key]) => key !== name)),
    }));
}

/**
 * Keeps `action` until the visitor signs in, with the page it was asked on and
 * what that page had open, so signing in anywhere (this tab, Google's window,
 * the emailed link in a new tab, a reload) carries it out there. A newer ask
 * replaces it.
 */
export function rememberPendingAction(action: AccountAction, now = Date.now()): PendingAccountAction {
  const page: Record<string, unknown> = {};
  for (const [name, snapshot] of Object.entries(useSignupPromptStore.getState().pageSnapshots)) {
    page[name] = snapshot();
  }
  const pending: PendingAccountAction = {
    action,
    returnTo: `${window.location.pathname}${window.location.search}`,
    page,
    askedAt: now,
  };
  StorageService.setItem(STORAGE_KEYS.PENDING_ACCOUNT_ACTION, pending);
  const stored = StorageService.getItem<unknown>(STORAGE_KEYS.PENDING_ACCOUNT_ACTION, null) !== null;
  useSignupPromptStore.setState({ askedHere: pending, askedHereUnstored: !stored });
  return pending;
}

/**
 * The ask waiting on a sign-in, if any, as browser storage holds it: another
 * tab may have asked, or carried it out already. Only in a browser that keeps
 * nothing does this page's own copy stand in.
 */
export function readPendingAction(now = Date.now()): PendingAccountAction | null {
  const stored = StorageService.getItem<unknown>(STORAGE_KEYS.PENDING_ACCOUNT_ACTION, null);
  if (stored !== null) {
    const pending = readPendingAccountAction(stored, now);
    // Expired or unreadable, it is dropped so it never surprises anyone later.
    if (!pending) forgetPendingAction();
    return pending;
  }
  const { askedHere, askedHereUnstored } = useSignupPromptStore.getState();
  return askedHereUnstored ? readPendingAccountAction(askedHere, now) : null;
}

/** Drops the ask: they closed the popup, or it was carried out. */
export function forgetPendingAction(): void {
  StorageService.removeItem(STORAGE_KEYS.PENDING_ACCOUNT_ACTION);
  useSignupPromptStore.setState({ askedHere: null, askedHereUnstored: false });
}

/**
 * Takes the waiting ask if it is `action` (same kind and target), so exactly
 * one control carries it out: after this, a reload or another control finds
 * nothing. Returns the ask as it was made, details included.
 */
export function takePendingAction<A extends AccountAction>(action: A, now = Date.now()): A | null {
  const pending = readPendingAction(now);
  if (!pending || accountActionTarget(pending.action) !== accountActionTarget(action)) return null;
  forgetPendingAction();
  return pending.action as A;
}

/**
 * What a control does once the visitor is signed in and knows their state:
 * carries out the ask waiting for it, once, unless it is already done (saved
 * on another device, say). Returns whether it ran.
 */
export function resumePendingAction<A extends AccountAction>(
  action: A,
  { isDone, resume }: { isDone: (asked: A) => boolean; resume: (asked: A) => void },
  now = Date.now(),
): boolean {
  const asked = takePendingAction(action, now);
  if (!asked || isDone(asked)) return false;
  resume(asked);
  return true;
}

/**
 * What the page part `name` had open when the waiting ask was made, when the
 * visitor has come back to that page from somewhere else (Google, the emailed
 * link, a reload) and so lost it; undefined when this page load made the ask
 * (it is still on screen), or there is nothing to put back.
 */
export function pageToRestore(name: string, pathname: string, now = Date.now()): unknown {
  if (useSignupPromptStore.getState().askedHere) return undefined;
  const pending = readPendingAction(now);
  if (!pending || !isPageOfPendingAction(pending, pathname)) return undefined;
  return pending.page[name];
}
