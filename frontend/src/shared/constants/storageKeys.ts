/**
 * All localStorage / sessionStorage key strings used by the app.
 *
 * Single source of truth - prevents silent key drift and makes it easy
 * to audit what the app persists on the device.
 *
 * Allowed per AGENTS.md localStorage policy:
 *   theme, userEmail, userProfile, i18n-language,
 *   the action a signed-out visitor asked for while it waits on their sign-in
 *   (Tony, 2026-12-08: an emailed sign-in link opens a new tab, which must
 *   carry it out too; it expires within the half hour), and
 *   the events, clubs and positions pages' search and filters, and the events
 *   page's view, per school (Tony, 2026-12-09: filters persist by default,
 *   until reset or sign-out; 2026-12-12: the view is kept too, until sign-out),
 *   the offer the visitor told the career tier they are after (Tony, 2026-12-31)
 * sessionStorage also holds, per event, the chat messages that have not
 * arrived yet and the one being written, until they are sent or the tab closes.
 * Site-wide cookies (siteCookie.ts) use these names too: the theme, and
 * whether the sign-up popup was dismissed (Tony, 2026-12-01: once dismissed it
 * never opens again by itself, on any school's subdomain), whether this browser
 * accepts optional cookies (Tony, 2026-12-27), whether it tries the ten
 * fast-app changes out (Tony, 2026-12-24), and the link that brought it to the
 * career tier (Tony, 2026-12-31: 30 days, only with optional cookies accepted).
 */

export const STORAGE_KEYS = {
  // Auth (cache only - backend is source of truth)
  USER_EMAIL: "userEmail",
  USER_PROFILE: "userProfile",

  // Appearance / device preferences
  THEME: "theme",
  // Apart from the cookie's name: until August 30, 2026 every visit stored the device's own setting under "theme".
  THEME_CHOICE: "theme_choice",
  LANGUAGE: "i18n-language",

  // "1" once this browser dismissed the sign-up popup (a site-wide cookie).
  SIGNUP_PROMPT_DISMISSED: "wat2do_signup_dismissed",
  // "accepted" or "rejected": this browser's answer about optional cookies (cookieChoice.store).
  COOKIE_CHOICE: "wat2do_cookie_choice",
  // "1" while this browser tries the ten fast-app changes out (quickUi.store).
  QUICK_UI: "wat2do_quick_ui",
  // What a signed-out visitor asked for (Save, Notify me...), until they sign in.
  PENDING_ACCOUNT_ACTION: "wat2do:pending-account-action",
  // Each list page's search and filters (and the events view) as the reader left them, one copy per school (keptFilters).
  EVENT_FILTERS: "wat2do:event-filters",
  CLUB_FILTERS: "wat2do:club-filters",
  POSITION_FILTERS: "wat2do:position-filters",
  // The offer the visitor is after, as they answered the career tier's question (careerChoice.store).
  CAREER_FIELD: "wat2do:career-field",
  // The code of the first link that brought this browser to the career tier (a site-wide cookie, linkCode).
  CAREER_LINK: "wat2do_career_link",

  // Session (sessionStorage, not localStorage); the ID is stored only once optional cookies are accepted.
  SESSION_ID: "wat2do_session_id",
  POSTER_SCAN_CONFIRMATION: "wat2do:poster-scan-confirmation",
  // What was written in the events' chats and has not arrived yet (chatSessions.store).
  EVENT_CHATS_UNSENT: "wat2do:event-chats-unsent",
} as const;
