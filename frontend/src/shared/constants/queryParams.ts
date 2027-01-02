/**
 * Centralized URL query parameter names.
 *
 * Every search-param key used across the app lives here so that renaming a
 * param only requires a single-line change.  Import individual keys or the
 * whole object:
 *
 *   import { QP } from "@/shared/constants/queryParams";
 *   searchParams.get(QP.SUBMISSION_ID);
 */

export const QP = {
  /** Identifies a specific event submission (uuid string) */
  SUBMISSION_ID: "submissionId",

  /** Identifies a specific QR-code / poster (uuid string) */
  QR_CODE_ID: "qrCodeId",

  /** Identifies a poster in campaign landing and dashboard links */
  POSTER_ID: "poster_id",

  /** UTM source used to identify poster-driven event landings */
  UTM_SOURCE: "utm_source",

  /** Initial school selection for auth redirects / deep links */
  SCHOOL: "school",

  /** Opens onboarding at its last step, the email switches (`/onboarding?step=emails`) */
  ONBOARDING_STEP: "step",

  /** Same-origin path restored after sign-in and onboarding */
  RETURN_TO: "returnTo",

  /** Authentication provider completing the shared callback route */
  OAUTH_PROVIDER: "oauth",

  /** Login-page marker for a failed external provider flow */
  OAUTH_ERROR: "oauthError",

  /** Whether a completed external login still needs onboarding */
  ONBOARDING_REQUIRED: "onboardingRequired",

  /** Overrides the initial page/mode on first load */
  PAGE_MODE: "pageMode",

  /** Tab selection: the profile's settings tab, or a club page's Positions tab */
  TAB: "tab",

  /** Opens a club page with its claim form open (`/clubs/<id>?claim=1`) */
  CLAIM_CLUB: "claim",

  /**
   * Opens the events page on the events an email named, at the list
   * (`/events?emailed=41,42`, where the morning email and its notification lead:
   * Rust `rendering::emailed_events_url`)
   */
  EMAILED_EVENTS: "emailed",

  /** Opens the events page on its results, past the featured rows (`/events?results=1`) */
  RESULTS: "results",

  /**
   * The least open positions the clubs page lists clubs with, while that filter
   * is on (`/clubs?positions=3`), so a copied address opens it filtered too
   */
  MIN_POSITIONS: "positions",

  /** Stripe sends someone who has just paid for a plan back with it (`/wat2offer?joined=1`) */
  JOINED: "joined",

  /** Stripe sends someone who left without paying back with it (`/wat2offer?unpaid=1`) */
  UNPAID: "unpaid",

  /** The code of the link that brought someone to the career tier (`/wat2offer?from=lsat-discord`), a row of `premium_links` */
  FROM: "from",

  /** The offer someone is after, chosen by the link that brought them (`/wat2offer?for=law`, a `CareerField`) */
  FOR: "for",

  /** Opens an event page with its share window open (`/events/<id>?share=1`, the code in a computer's share window) */
  SHARE: "share",
} as const;
