import positionsControl from "../../../../../backend/controlbox/positions.json" with { type: "json" };
import type { TFunction } from "i18next";
import type { Position } from "@/shared/types";
import { schoolCalendarDate } from "@/shared/utils/date";
import { dateTimeFormat } from "@/shared/utils/dateTimeFormat";

const DAY_MS = 24 * 60 * 60 * 1000;

function positionDeadline(position: Pick<Position, "deadline_at" | "deadline_date">): Date | null {
  const rawDeadline = position.deadline_at
    ? position.deadline_at
    : position.deadline_date
      ? `${position.deadline_date}T00:00:00Z`
      : null;
  if (!rawDeadline) return null;

  const deadline = new Date(rawDeadline);
  return Number.isNaN(deadline.getTime()) ? null : deadline;
}

export function formatPositionDeadlineBadge(
  position: Pick<Position, "deadline_at" | "deadline_date">,
  locale: string,
  timeZone: string,
): string | null {
  const deadline = positionDeadline(position);
  if (!deadline) return null;
  return dateTimeFormat(locale, {
    month: "short",
    day: "numeric",
    timeZone: position.deadline_at ? timeZone : "UTC",
  }).format(deadline);
}

export function formatPositionDeadline(
  position: Position,
  locale: string,
  timeZone: string,
): string | null {
  const deadline = positionDeadline(position);
  if (!deadline) return null;
  return dateTimeFormat(
    locale,
    position.deadline_at
      ? { dateStyle: "medium", timeStyle: "long", timeZone }
      : { dateStyle: "medium", timeZone: "UTC" },
  ).format(deadline);
}

/** The words for a deadline that has passed or is about to, in place of its date. */
export type PositionUrgencyKey = "positions.closed" | "positions.dueToday" | "positions.dueTomorrow";

/**
 * Those words for one position on the school's calendar, or null while its
 * deadline is further off or it has none. A deadline with a time closes at that
 * time; one with only a date stays open through that day.
 */
export function positionUrgencyKey(
  position: Pick<Position, "deadline_at" | "deadline_date">,
  timeZone: string,
  now: number,
): PositionUrgencyKey | null {
  const deadline = positionDeadline(position);
  if (!deadline) return null;
  if (position.deadline_at && deadline.getTime() <= now) return "positions.closed";
  const lastDay = position.deadline_at ? schoolCalendarDate(deadline, timeZone) : deadline;
  const daysLeft = (lastDay.getTime() - schoolCalendarDate(now, timeZone).getTime()) / DAY_MS;
  if (daysLeft < 0) return "positions.closed";
  if (daysLeft === 0) return "positions.dueToday";
  return daysLeft === 1 ? "positions.dueTomorrow" : null;
}

/**
 * Whether a position still takes applications: active, the post it came from still up, not
 * past its deadline (`positionUrgencyKey`), and with no deadline, added after `undatedCutoff`.
 */
export function isPositionOpen(
  position: Pick<Position, "is_active" | "source_gone" | "deadline_at" | "deadline_date" | "added_at">,
  timeZone: string,
  now: number,
  undatedCutoff = undatedPositionCutoff(now),
): boolean {
  if (!position.is_active || position.source_gone || positionUrgencyKey(position, timeZone, now) === "positions.closed") return false;
  return Boolean(position.deadline_date) || Date.parse(position.added_at) >= undatedCutoff;
}

interface DeadlineLabelOptions {
  t: TFunction;
  locale: string;
  timeZone: string;
  now: number;
  /** Says "Due today" or "Due tomorrow" for a deadline that close, in place of its date. */
  inWords: boolean;
}

/**
 * A position's deadline as its card words it: when it is due, or that it is
 * closed (with the day, unless it closed before its deadline). Null for an
 * open position without one.
 */
export function positionDeadlineLabel(
  position: Pick<Position, "is_active" | "source_gone" | "deadline_at" | "deadline_date" | "added_at">,
  { t, locale, timeZone, now, inWords }: DeadlineLabelOptions,
): string | null {
  const urgency = positionUrgencyKey(position, timeZone, now);
  const date = formatPositionDeadlineBadge(position, locale, timeZone);
  if (urgency === "positions.closed") return t("positions.closedOn", { date });
  if (!isPositionOpen(position, timeZone, now)) return t("positions.closed");
  if (inWords && urgency) return t(urgency);
  return date && t("positions.due", { date });
}

/** The positions with a deadline, the one that closes first leading. One with only a date closes as that day ends. */
export function closingSoonest(positions: readonly Position[]): Position[] {
  return positions
    .flatMap((position) => {
      const deadline = positionDeadline(position);
      return deadline ? [{ position, closesAt: deadline.getTime() + (position.deadline_at ? 0 : DAY_MS) }] : [];
    })
    .sort((a, b) => a.closesAt - b.closesAt)
    .map(({ position }) => position);
}

/** Match the backend's UTC calendar-month expiry, including short months and DST. */
export function undatedPositionCutoff(now: number): number {
  const cutoff = new Date(now);
  const day = cutoff.getUTCDate();
  cutoff.setUTCDate(1);
  cutoff.setUTCMonth(cutoff.getUTCMonth() - positionsControl.undated_visibility_months);
  const lastDay = new Date(Date.UTC(cutoff.getUTCFullYear(), cutoff.getUTCMonth() + 1, 0)).getUTCDate();
  cutoff.setUTCDate(Math.min(day, lastDay));
  return cutoff.getTime();
}
