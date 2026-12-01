/**
 * All localStorage / sessionStorage key strings used by the app.
 *
 * Single source of truth - prevents silent key drift and makes it easy
 * to audit what the app persists on the device.
 *
 * Allowed per AGENTS.md localStorage policy:
 *   theme, userEmail, userProfile, i18n-language
 * Site-wide cookies (siteCookie.ts) share these names too: theme, and the
 * sign-up prompt's browsing time (Tony, 2026-12-01: a reload, a new tab or
 * another school's subdomain must not restart it).
 */

export const STORAGE_KEYS = {
  // Auth (cache only - backend is source of truth)
  USER_EMAIL: "userEmail",
  USER_PROFILE: "userProfile",

  // Appearance / device preferences
  THEME: "theme",
  LANGUAGE: "i18n-language",

  // How long this browser has shown a signed-out visitor any Wat2Do site (a
  // site-wide cookie, useSignupPrompt).
  SIGNUP_PROMPT_BROWSED_MS: "wat2do_signup_browsed_ms",

  // Session (sessionStorage, not localStorage)
  SESSION_ID: "wat2do_session_id",
  POSTER_SCAN_CONFIRMATION: "wat2do:poster-scan-confirmation",
} as const;
