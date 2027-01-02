import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";
import { StorageService } from "@/shared/services/storageService";

const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export type CookieChoice = "accepted" | "rejected";

function savedChoice(): CookieChoice | null {
  const saved = readCookie(STORAGE_KEYS.COOKIE_CHOICE);
  return saved === "accepted" || saved === "rejected" ? saved : null;
}

/**
 * Whether this browser accepts optional cookies (Tony, 2026-12-27), asked by
 * `CookieChoiceBox`, changed in the data policy and kept in a cookie every
 * school's site shares. Until it says yes, nothing optional is stored: Google
 * Analytics never loads and the ID event clicks carry stays in memory. Anything
 * else that only measures use must wait for it too, be taken away by a no
 * (`applyChoice`), and be listed in the data policy's cookie section.
 */
const useCookieChoiceStore = create<{ choice: CookieChoice | null }>(() => ({
  choice: savedChoice(),
}));

export function optionalCookiesAccepted(): boolean {
  return useCookieChoiceStore.getState().choice === "accepted";
}

/** A no also takes away what an earlier yes let this browser keep; Google's own cookies go in `stopAnalytics`. */
function applyChoice(choice: CookieChoice): void {
  if (choice === "rejected") {
    StorageService.removeSessionItem(STORAGE_KEYS.SESSION_ID);
    writeSiteCookie(STORAGE_KEYS.CAREER_LINK, "", 0);
  }
  useCookieChoiceStore.setState({ choice });
}

export function setCookieChoice(choice: CookieChoice): void {
  writeSiteCookie(STORAGE_KEYS.COOKIE_CHOICE, choice, MAX_AGE_SECONDS);
  applyChoice(choice);
}

/** Takes up an answer given since this page opened, in another tab or on another school's site. */
export function rereadCookieChoice(): void {
  const saved = savedChoice();
  if (saved !== null && saved !== useCookieChoiceStore.getState().choice) applyChoice(saved);
}

/** Null in the server's HTML and while the page hydrates, so cached pages never differ. */
export function useCookieChoice(): CookieChoice | null {
  return useSyncExternalStore(
    useCookieChoiceStore.subscribe,
    () => useCookieChoiceStore.getState().choice,
    () => null,
  );
}
