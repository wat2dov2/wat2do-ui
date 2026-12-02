/**
 * All localStorage / sessionStorage key strings used by the app.
 *
 * Single source of truth - prevents silent key drift and makes it easy
 * to audit what the app persists on the device.
 *
 * Allowed per AGENTS.md localStorage policy:
 *   theme, userEmail, userProfile, i18n-language
 * Site-wide cookies (siteCookie.ts) use these names too: the theme, and
 * whether the sign-up popup was dismissed (Tony, 2026-12-01: once dismissed it
 * never opens again by itself, on any school's subdomain).
 */

export const STORAGE_KEYS = {
  // Auth (cache only - backend is source of truth)
  USER_EMAIL: "userEmail",
  USER_PROFILE: "userProfile",

  // Appearance / device preferences
  THEME: "theme",
  LANGUAGE: "i18n-language",

  // "1" once this browser dismissed the sign-up popup (a site-wide cookie).
  SIGNUP_PROMPT_DISMISSED: "wat2do_signup_dismissed",

  // Session (sessionStorage, not localStorage)
  SESSION_ID: "wat2do_session_id",
  POSTER_SCAN_CONFIRMATION: "wat2do:poster-scan-confirmation",
} as const;
