import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { readCookie, writeSiteCookie } from "@/shared/services/siteCookie";

const KEPT_SECONDS = 30 * 24 * 60 * 60;

/** A code as `premium_links` spells it; null for anything else. */
export function readLinkCode(value: string | null): string | null {
  return value !== null && /^[a-z0-9-]{2,32}$/.test(value) ? value : null;
}

/** The code of the first link that brought this browser here in the last 30 days, on any school's site. */
export function keptLinkCode(): string | null {
  return readLinkCode(readCookie(STORAGE_KEYS.CAREER_LINK));
}

export function keepLinkCode(code: string): void {
  writeSiteCookie(STORAGE_KEYS.CAREER_LINK, code, KEPT_SECONDS);
}
