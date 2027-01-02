import type { ApiPremiumPlan } from "@/shared/generated";

/**
 * What a signed-out visitor asked for that needs an account (Tony,
 * 2026-12-08): they press Save, Notify me or Follow, sign in or up through
 * the popup, and come back to the same page, the same drawer open, with that
 * action done. The ask waits in this browser until they are signed in, so it
 * survives Google's window, an emailed sign-in link opened in a new tab, and a
 * phone reloading the page meanwhile.
 */
export type AccountAction =
  | { kind: "saveEvent"; eventId: number }
  | { kind: "notifyMe"; eventId: number }
  | { kind: "freeTicket"; eventId: number; dateId: string }
  /** Paid tickets need a payment step: coming back only picks the same date and count again. */
  | { kind: "buyTickets"; eventId: number; dateId: string; quantity: number }
  | { kind: "savePosition"; positionId: number }
  | { kind: "followClub"; clubId: number }
  | { kind: "goingFilter" }
  | { kind: "joinPromoters" }
  | { kind: "acceptInvite"; token: string }
  /** To read and write in an event's chat. */
  | { kind: "openChat"; eventId: number }
  /** Going on to pay for a plan of the career tier. */
  | { kind: "joinPlan"; plan: ApiPremiumPlan };

/** An ask waiting on the visitor's sign-in, as this browser keeps it. */
export interface PendingAccountAction {
  action: AccountAction;
  /** The page it was asked on (path and query), where sign-in brings them back. */
  returnTo: string;
  /** What the page had open outside its URL (a drawer, its filters), by the part that keeps it. */
  page: Record<string, unknown>;
  /** When it was asked (ms since epoch). */
  askedAt: number;
}

/**
 * How long an ask waits: the emailed code and link last 15 minutes
 * (`authentication.json`), and a new account goes through onboarding after
 * that, so twice that. Long enough to finish signing up, short enough that an
 * abandoned ask never surprises someone much later.
 */
export const PENDING_ACCOUNT_ACTION_MS = 30 * 60 * 1000;

/**
 * What an ask is for, which makes two asks the same: its kind and its target,
 * not its details (the date a ticket was for), which the control fills in again.
 */
export function accountActionTarget(action: AccountAction): string {
  switch (action.kind) {
    case "saveEvent":
    case "notifyMe":
    case "freeTicket":
    case "buyTickets":
    case "openChat":
      return `${action.kind}:${action.eventId}`;
    case "savePosition":
      return `${action.kind}:${action.positionId}`;
    case "followClub":
      return `${action.kind}:${action.clubId}`;
    case "acceptInvite":
      return `${action.kind}:${action.token}`;
    case "joinPlan":
      return `${action.kind}:${action.plan === "company" ? "data" : "student"}`;
    case "goingFilter":
    case "joinPromoters":
      return action.kind;
  }
}

const isId = (value: unknown): value is number => Number.isSafeInteger(value) && (value as number) > 0;
const isPlan = (value: unknown): value is ApiPremiumPlan => value === "month" || value === "term" || value === "company";
const isText = (value: unknown): value is string => typeof value === "string" && value.length > 0;

/** The action in what was read back, or null when it is not one this site asks for. */
function readAction(value: unknown): AccountAction | null {
  if (!value || typeof value !== "object") return null;
  const action = value as Record<string, unknown>;
  switch (action.kind) {
    case "saveEvent":
    case "notifyMe":
    case "openChat":
      return isId(action.eventId) ? { kind: action.kind, eventId: action.eventId } : null;
    case "freeTicket":
      return isId(action.eventId) && isText(action.dateId)
        ? { kind: action.kind, eventId: action.eventId, dateId: action.dateId }
        : null;
    case "buyTickets":
      return isId(action.eventId) && isText(action.dateId) && isId(action.quantity)
        ? { kind: action.kind, eventId: action.eventId, dateId: action.dateId, quantity: action.quantity }
        : null;
    case "savePosition":
      return isId(action.positionId) ? { kind: action.kind, positionId: action.positionId } : null;
    case "followClub":
      return isId(action.clubId) ? { kind: action.kind, clubId: action.clubId } : null;
    case "acceptInvite":
      return isText(action.token) ? { kind: action.kind, token: action.token } : null;
    case "joinPlan":
      return isPlan(action.plan) ? { kind: action.kind, plan: action.plan } : null;
    case "goingFilter":
    case "joinPromoters":
      return { kind: action.kind };
    default:
      return null;
  }
}

/** A same-site path: one that starts with a single slash. */
function isSitePath(value: unknown): value is string {
  return typeof value === "string" && value.startsWith("/") && !value.startsWith("//") && !value.includes("\\");
}

/**
 * The ask kept in this browser, while it still waits: null when there is
 * none, it is not one this site asks for, or it has expired by `now`.
 */
export function readPendingAccountAction(value: unknown, now: number): PendingAccountAction | null {
  if (!value || typeof value !== "object") return null;
  const stored = value as Record<string, unknown>;
  const action = readAction(stored.action);
  const askedAt = stored.askedAt;
  if (!action || !isSitePath(stored.returnTo) || typeof askedAt !== "number") return null;
  if (askedAt > now || now - askedAt > PENDING_ACCOUNT_ACTION_MS) return null;
  const page = stored.page && typeof stored.page === "object" && !Array.isArray(stored.page)
    ? stored.page as Record<string, unknown>
    : {};
  return { action, returnTo: stored.returnTo, page, askedAt };
}

/** Whether the visitor is on the page an ask was made on (its path; the query is the page's own). */
export function isPageOfPendingAction(pending: PendingAccountAction, pathname: string): boolean {
  const asked = new URL(pending.returnTo, "https://wat2do.local").pathname.replace(/\/$/, "") || "/";
  return asked === (pathname.replace(/\/$/, "") || "/");
}
