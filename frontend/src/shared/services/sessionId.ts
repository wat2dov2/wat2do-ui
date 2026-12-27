import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { optionalCookiesAccepted } from "@/shared/store/cookieChoice.store";

/** This page load's random ID, in memory alone. */
let pageSessionId: string | null = null;

/** The ID clicks carry: kept for the browser tab once optional cookies are accepted, else for this page load. */
export function getSessionId(): string {
  const accepted = optionalCookiesAccepted();
  if (!accepted) sessionStorage.removeItem(STORAGE_KEYS.SESSION_ID);
  pageSessionId ??= sessionStorage.getItem(STORAGE_KEYS.SESSION_ID) ?? crypto.randomUUID();
  if (accepted) sessionStorage.setItem(STORAGE_KEYS.SESSION_ID, pageSessionId);
  return pageSessionId;
}
