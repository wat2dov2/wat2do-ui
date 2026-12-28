/**
 * When the dismissible sign-up popup opens for a signed-out visitor (Tony,
 * 2026-12-01). An action that needs an account (Save, Notify me, Follow:
 * `AccountAction`) always opens it. Adding to a calendar and scrolling far
 * down a list only suggest one: once the popup has been dismissed they never
 * open it again, and the calendar carries on without an account.
 */
export type SignupPromptReason = "account" | "calendar" | "scroll";

/** Viewport heights a visitor scrolls down a list before the popup suggests an account. */
export const SIGNUP_PROMPT_SCROLL_VIEWPORTS = 3;

/** How long after they have scrolled that far it opens (Tony, 2026-12-28: at once was too early). */
const SIGNUP_PROMPT_DELAY_MS = 10_000;

export function signupPromptOpens(reason: SignupPromptReason, dismissed: boolean): boolean {
  return reason === "account" || !dismissed;
}

/** The list pages whose scrolling can open it: events, clubs and positions. */
export function signupPromptWatchesScrollOn(pathname: string): boolean {
  return /^\/(events|clubs|positions)\/?$/.test(pathname);
}

/** The distance scrolled down so far after the scroller moved from `fromTop` to `toTop`; scrolling back up counts nothing. */
export function addScrolledDown(scrolledPx: number, fromTop: number, toTop: number): number {
  return scrolledPx + Math.max(toTop - fromTop, 0);
}

export function scrolledFarEnough(scrolledPx: number, viewportPx: number): boolean {
  return viewportPx > 0 && scrolledPx >= SIGNUP_PROMPT_SCROLL_VIEWPORTS * viewportPx;
}

/** What is left of the wait at `now`, for a visitor who had scrolled far enough at `scrolledFarAt`. */
export function signupPromptWaitMs(scrolledFarAt: number, now: number): number {
  return Math.max(scrolledFarAt + SIGNUP_PROMPT_DELAY_MS - now, 0);
}

/**
 * Search engines and automated browsers (link previews, our own page films and
 * browser tests) read the site signed out; none of them can make an account,
 * so the popup never covers what they see.
 */
export function isAutomatedBrowser(agent: Pick<Navigator, "userAgent" | "webdriver">): boolean {
  return agent.webdriver || /bot|crawl|spider|slurp|preview|headless|lighthouse/i.test(agent.userAgent);
}
