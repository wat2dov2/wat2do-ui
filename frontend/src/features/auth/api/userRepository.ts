/**
 * User Repository
 * Internal data layer for auth feature
 * Handles user data persistence (localStorage for profile cache, in-memory for tokens)
 */

import { readCookie } from "@/shared/services/siteCookie";
import { StorageService } from "@/shared/services/storageService";
import { STORAGE_KEYS } from "@/shared/constants/storageKeys";
import { setAccessToken, clearAccessToken, isAuthSessionInvalid } from "@/shared/services/apiClient";
import authentication from "../../../../../backend/controlbox/authentication.json" with { type: "json" };

/** Same-tab notification event for cached auth/profile updates. */
export const AUTH_STATE_REFRESH_EVENT = "auth-state-refresh";

export interface UserClubSummary {
  id: number;
  club_name: string;
  /** The school whose site the club's pages live on. */
  school: string | null;
}

function notifyAuthStateChanged(): void {
  if (typeof window !== "undefined") {
    try {
      window.dispatchEvent(new Event(AUTH_STATE_REFRESH_EVENT));
    } catch (err) {
      console.error("Failed to dispatch auth-state-refresh event:", err);
    }
  }
}

export interface UserProfile {
  /** User UUID (from backend `users.id`). */
  id: string;
  /** Mirrors backend ``users.full_name``; null when the user never set one. */
  fullName: string | null;
  /** Mirrors backend ``users.avatar_url``. */
  avatarUrl: string | null;
  faculty: string;
  interests: string[];
  isFirstYear: boolean;
  school: string;
  /** Mirrors the backend ``role`` column ("user" | "admin"). Defaults to "user". */
  role: "user" | "admin";
  /** True when the user owns at least one club. */
  hasClub: boolean;
  /** Clubs associated with the user. */
  clubs: UserClubSummary[];
  /** Currently selected associated club, if any. */
  clubId: number | null;
  clubName: string | null;
  /** Interac e-Transfer destination for the promoter program. */
  payoutEmail: string | null;
  /** Server-owned time at which promoter Terms were accepted. */
  promoterTosAcceptedAt: string | null;
  /** Accepted promoter Terms version. */
  promoterTosVersion: string | null;
  /** The site shows this account which hosts are not student clubs while campus events are tried out (`/users/me` `campus_events`). */
  campusEvents: boolean;
  /** A membership of the career tier runs, a late or a cancelled one included. */
  premiumMember: boolean;
  /** The account has or had a plan of the career tier. */
  premiumBilling: boolean;
}

// ── In-memory caches ────────────────────────────────────────────────
// Avoid re-parsing localStorage JSON on every read (ProtectedRoute,
// readAuthFlags, getUserId on every EventsPage render, etc.). `undefined`
// means "not loaded" - the next read will populate from localStorage.
// Writes invalidate immediately; cross-tab "storage" events invalidate
// the cache lazily so the next reader sees the new value.

let _cachedEmail: string | null | undefined;
let _cachedProfile: UserProfile | null | undefined;

function invalidateCaches(): void {
  _cachedEmail = undefined;
  _cachedProfile = undefined;
}

if (typeof window !== "undefined") {
  window.addEventListener("storage", (e) => {
    if (e.key === STORAGE_KEYS.USER_EMAIL || e.key === STORAGE_KEYS.USER_PROFILE || e.key === null) {
      invalidateCaches();
    }
  });
  // A request that finds the session over clears the storage, then says so; what is held here goes with it.
  window.addEventListener(AUTH_STATE_REFRESH_EVENT, () => {
    if (isAuthSessionInvalid()) invalidateCaches();
  });
}

// --- Email ---

export function loadUserEmail(): string | null {
  if (_cachedEmail !== undefined) return _cachedEmail;
  _cachedEmail = StorageService.getItem<string | null>(STORAGE_KEYS.USER_EMAIL, null);
  return _cachedEmail;
}

export function saveUserEmail(email: string | null, notify = true): void {
  if (email) {
    StorageService.setItem(STORAGE_KEYS.USER_EMAIL, email);
  } else {
    StorageService.removeItem(STORAGE_KEYS.USER_EMAIL);
  }
  _cachedEmail = email;
  if (notify) notifyAuthStateChanged();
}

// --- Profile ---

export function loadUserProfile(): UserProfile | null {
  if (_cachedProfile !== undefined) return _cachedProfile;
  _cachedProfile = StorageService.getItem<UserProfile | null>(STORAGE_KEYS.USER_PROFILE, null);
  return _cachedProfile;
}

export function saveUserProfile(profile: UserProfile): void {
  StorageService.setItem(STORAGE_KEYS.USER_PROFILE, profile);
  _cachedProfile = profile;
  notifyAuthStateChanged();
}

function clearUserProfile(notify = true): void {
  StorageService.removeItem(STORAGE_KEYS.USER_PROFILE);
  _cachedProfile = null;
  if (notify) notifyAuthStateChanged();
}

// --- Session presence ---

/**
 * Whether this browser may hold a session worth refreshing. The API keeps a
 * readable cookie beside its httpOnly refresh cookie, on every campus and for
 * the same lifetime: `1` while the browser holds a session, `0` once the API
 * has found it holds none. Only that `0`, with nothing cached here, rules a
 * session out. Without the cookie (a new browser, or a session from before
 * it, whose cache Safari may have deleted) one refresh finds out.
 */
export function mayHoldSession(): boolean {
  return signedInCookie() !== "0" || loadUserEmail() !== null || loadUserProfile() !== null;
}

/** Whether the API's readable cookie says this browser holds a session, set by any of its pages. */
export function hasSessionCookie(): boolean {
  return signedInCookie() === "1";
}

function signedInCookie(): string | null {
  return readCookie(authentication.signed_in_cookie);
}

// --- Tokens (in-memory via apiClient) ---

export function saveAccessToken(token: string): void {
  setAccessToken(token);
  notifyAuthStateChanged();
}

// --- Full clear on logout ---

export function clearAllAuthData(): void {
  saveUserEmail(null, false);
  clearUserProfile(false);
  clearAccessToken();
  notifyAuthStateChanged();
}
