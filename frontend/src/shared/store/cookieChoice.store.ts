import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";

const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

export type CookieChoice = "accepted" | "rejected";

function savedChoice(): CookieChoice | null {
  const saved = readCookie(STORAGE_KEYS.COOKIE_CHOICE);
  return saved === "accepted" || saved === "rejected" ? saved : null;
}

/**
 * Whether this browser accepts optional cookies (Tony, 2026-12-27), asked by
 * `CookieChoiceBox` and kept in a cookie every school's site shares. Until it
 * says yes, nothing optional is stored: Google Analytics never loads and the ID
 * event clicks carry stays in memory. Anything else that only measures use must
 * wait for it too, and be listed in the data policy's cookie section.
 */
const useCookieChoiceStore = create<{ choice: CookieChoice | null; reopened: boolean }>(() => ({
  choice: savedChoice(),
  reopened: false,
}));

export function optionalCookiesAccepted(): boolean {
  return useCookieChoiceStore.getState().choice === "accepted";
}

export function setCookieChoice(choice: CookieChoice): void {
  writeSiteCookie(STORAGE_KEYS.COOKIE_CHOICE, choice, MAX_AGE_SECONDS);
  useCookieChoiceStore.setState({ choice, reopened: false });
}

/** Opens the box again, for someone who wants to change their answer. */
export function askCookieChoice(): void {
  useCookieChoiceStore.setState({ reopened: true });
}

/** Null in the server's HTML and while the page hydrates, so cached pages never differ. */
export function useCookieChoice(): CookieChoice | null {
  return useSyncExternalStore(
    useCookieChoiceStore.subscribe,
    () => useCookieChoiceStore.getState().choice,
    () => null,
  );
}

/** Whether someone opened the box again and has not answered yet. */
export function useCookieChoiceReopened(): boolean {
  return useCookieChoiceStore((state) => state.reopened);
}
