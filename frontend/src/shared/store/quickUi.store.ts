import { useSyncExternalStore } from "react";
import { create } from "zustand";

import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";

const MAX_AGE_SECONDS = 60 * 60 * 24 * 365;

/**
 * Whether this browser tries out the ten fast-app changes (Tony, 2026-12-24:
 * "only viewable to" his own account until he opens them to everyone). The
 * auth feature turns it on for the preview account alone
 * (`QuickUiPreview`); it is kept in a site-wide cookie because half of the
 * changes are on the sign-in screens, where nobody is signed in yet.
 */
const useQuickUiStore = create<{ on: boolean }>(() => ({
  on: readCookie(STORAGE_KEYS.QUICK_UI) === "1",
}));

export function setQuickUi(on: boolean): void {
  if (useQuickUiStore.getState().on === on) return;
  writeSiteCookie(STORAGE_KEYS.QUICK_UI, on ? "1" : "", on ? MAX_AGE_SECONDS : 0);
  useQuickUiStore.setState({ on });
}

/** False in the server's HTML and while the page hydrates, so cached pages never differ. */
export function useQuickUi(): boolean {
  return useSyncExternalStore(
    useQuickUiStore.subscribe,
    () => useQuickUiStore.getState().on,
    () => false,
  );
}
