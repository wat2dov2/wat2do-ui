import { create } from "zustand";
import type { SignupPromptReason } from "@/features/auth/lib/signupPrompt";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";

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
  /** Runs once they sign in through the popup, e.g. the save they pressed. */
  onSignedIn?: () => void;
  /** Runs when they close it instead, e.g. the calendar they asked for. */
  onDismissed?: () => void;
}

interface SignupPromptState {
  prompt: SignupPromptRequest | null;
  open: (prompt: SignupPromptRequest) => void;
  /** Closes the popup: signed in, or dismissed (remembered for good). */
  settle: (signedIn: boolean) => void;
}

export const useSignupPromptStore = create<SignupPromptState>((set, get) => ({
  prompt: null,
  open: (prompt) => set({ prompt }),
  settle: (signedIn) => {
    const prompt = get().prompt;
    if (!prompt) return;
    set({ prompt: null });
    if (signedIn) {
      prompt.onSignedIn?.();
      return;
    }
    markSignupPromptDismissed();
    prompt.onDismissed?.();
  },
}));
