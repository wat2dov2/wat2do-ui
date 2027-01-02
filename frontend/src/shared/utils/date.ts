import { controlBox } from "@/shared/config/controlBox";
import { dateLocales, dateTimeFormat } from "@/shared/utils/dateTimeFormat";
import { formatInTimeZone, fromZonedTime } from "date-fns-tz";

// Each is built once and kept, as dateTimeFormat keeps its own.
const relativeTimeFormats = new Map<string, Intl.RelativeTimeFormat>();

/** With `auto` a day away is "tomorrow", with `always` "in 1 day". */
function relativeTimeFormat(locale: string, numeric: "auto" | "always"): Intl.RelativeTimeFormat {
  const key = `${locale} ${numeric}`;
  let formatter = relativeTimeFormats.get(key);
  if (!formatter) {
    formatter = new Intl.RelativeTimeFormat(dateLocales(locale), { numeric });
    relativeTimeFormats.set(key, formatter);
  }
  return formatter;
}

/** "in 5 minutes", and from an hour on "in 2 hours": rounded up, so that it is never too early. */
export function formatTimeUntil(seconds: number, locale: string): string {
  const minutes = Math.ceil(seconds / 60);
  const formatter = relativeTimeFormat(locale, "always");
  return minutes < 60 ? formatter.format(minutes, "minute") : formatter.format(Math.ceil(minutes / 60), "hour");
}

/** Calendar-only dates use UTC fields for arithmetic, not as event instants. */
export function schoolCalendarDate(value: Date | number, timeZone: string): Date {
  const parts = dateTimeFormat("en-US", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" })
    .formatToParts(new Date(value));
  const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((item) => item.type === type)?.value);
  return new Date(Date.UTC(part("year"), part("month") - 1, part("day")));
}

export function toLocalDateTimeInput(value: Date | string | number, timeZone: string): string {
  return formatInTimeZone(value, timeZone, "yyyy-MM-dd'T'HH:mm");
}

/** An instant as ISO 8601 on `timeZone`'s clock, with its UTC offset ("2026-12-10T18:00:00-05:00"). */
export function toZonedIsoString(value: Date | string | number, timeZone: string): string {
  return formatInTimeZone(value, timeZone, "yyyy-MM-dd'T'HH:mm:ssXXX");
}

export function localDateTimeToUtc(value: string, timeZone: string, originalUtc?: string): string {
  // Preserve an unchanged instant, including the second occurrence of a repeated DST hour.
  if (originalUtc && toLocalDateTimeInput(originalUtc, timeZone) === value) return originalUtc;
  const instant = fromZonedTime(value, timeZone);
  if (!Number.isFinite(instant.getTime()) || toLocalDateTimeInput(instant, timeZone) !== value.slice(0, 16)) {
    throw new RangeError("Invalid school-local date/time");
  }
  return instant.toISOString();
}

/**
 * Where an event sits in the feed's date sections: the two named near-term
 * sections, or a Monday-to-Sunday week range. Everything beyond tomorrow is a
 * range, so the feed reads "Today, Tomorrow, <rest of this week>, then one
 * section per following week". A list that includes past events ends with
 * one Past section for the events that already ended.
 */
export type EventDateSection =
  | { kind: "today" }
  | { kind: "tomorrow" }
  | { kind: "range"; startMs: number; endMs: number }
  | { kind: "past" };

export interface Occurrence {
  dtstart_utc: string;
  dtend_utc?: string | null;
  /** Only when nobody gave its hour: the last second of its last day at its school. */
  day_ends_utc?: string | null;
}

/** Whether an hour was given for an instant: one nobody gave is stored as the first or last minute of its day. */
export function hasStatedHour(instant: Date | number, timeZone: string): boolean {
  return !["00:00", "23:59"].includes(toLocalDateTimeInput(instant, timeZone).slice(11));
}

/**
 * The first and last day ("2027-01-15") of a date whose hour nobody gave, or null
 * when its start or its end names one. Whatever shows when an event is names such
 * a day alone: "12:00 AM" would be an hour nobody gave. The server's twin is
 * `days_without_hour` (`rust/src/event_days.rs`).
 */
export function daysWithoutHour(
  { dtstart_utc, dtend_utc }: Occurrence,
  timeZone: string,
): { first: string; last: string } | null {
  const startMs = Date.parse(dtstart_utc);
  if (!Number.isFinite(startMs)) return null;
  const [first, startsAt] = toLocalDateTimeInput(startMs, timeZone).split("T");
  if (startsAt !== "00:00") return null;
  const endMs = Date.parse(dtend_utc ?? "");
  if (!(endMs > startMs)) return { first, last: first };
  if (hasStatedHour(endMs, timeZone)) return null;
  // Midnight ends the day before it.
  return { first, last: toLocalDateTimeInput(endMs - 1, timeZone).slice(0, 10) };
}

/**
 * The moment an occurrence stops being visible in the feed.
 *
 * An occurrence with no end time stays visible for a fixed window after it
 * starts, and a day without an hour until that day is over at its school. The
 * server's twin is `listed_until` (`rust/src/event_days.rs`). The feed filter,
 * date sections and attendance clock read this rule so counting, rendering and
 * registration use the same end instant.
 * Returns `null` when the occurrence has no usable start.
 */
export function occurrenceVisibleUntilMs(occurrence: Occurrence): number | null {
  const startTimeMs = new Date(occurrence.dtstart_utc).getTime();
  if (Number.isNaN(startTimeMs)) return null;

  const endTimeMs = Date.parse(occurrence.day_ends_utc ?? occurrence.dtend_utc ?? "");
  if (!Number.isNaN(endTimeMs)) return endTimeMs;

  return startTimeMs + controlBox.eventDiscovery.eventWithoutEndVisibilityMs;
}

/** Whether an occurrence is still in progress or starts in the future. */
export function isActiveOrUpcomingOccurrence(
  occurrence: Occurrence,
  currentTimeMs: number,
): boolean {
  const visibleUntilMs = occurrenceVisibleUntilMs(occurrence);
  return visibleUntilMs !== null && visibleUntilMs >= currentTimeMs;
}

/**
 * The moment an event's last occurrence stops being visible, or `null` when
 * none has a usable start. An event is still on exactly until this moment.
 */
export function eventVisibleUntilMs(event: { occurrences?: Occurrence[] }): number | null {
  let latestMs: number | null = null;
  for (const occurrence of event.occurrences ?? []) {
    const visibleUntilMs = occurrenceVisibleUntilMs(occurrence);
    if (visibleUntilMs !== null && (latestMs === null || visibleUntilMs > latestMs)) {
      latestMs = visibleUntilMs;
    }
  }
  return latestMs;
}

export function hasActiveEventOccurrence(
  event: { occurrences?: Occurrence[] },
  currentTimeMs: number,
): boolean {
  const visibleUntilMs = eventVisibleUntilMs(event);
  return visibleUntilMs !== null && visibleUntilMs >= currentTimeMs;
}

/** Whether every occurrence is over; an event with no usable date has not ended, it is undated. */
export function hasEventEnded(
  event: { occurrences?: Occurrence[] },
  currentTimeMs: number = Date.now(),
): boolean {
  const visibleUntilMs = eventVisibleUntilMs(event);
  return visibleUntilMs !== null && visibleUntilMs < currentTimeMs;
}

const sameDay = (firstDate: Date, secondDate: Date): boolean =>
  firstDate.getTime() === secondDate.getTime();

/** Parse a date-only form value as local calendar time, never UTC midnight. */
export function parseLocalDateValue(value: string): Date | undefined {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!match) return undefined;

  const [, year, month, day] = match;
  const date = new Date(Number(year), Number(month) - 1, Number(day));
  return date.getFullYear() === Number(year) &&
    date.getMonth() === Number(month) - 1 &&
    date.getDate() === Number(day)
    ? date
    : undefined;
}

/** "12:00 AM" for a local date and time read off a poster, as the form's own pickers hold one. */
export function formatPosterTime(value: string, locale: string): string {
  return dateTimeFormat(locale, { hour: "numeric", minute: "2-digit" }).format(new Date(value));
}

/**
 * Resolve the primary occurrence from an event's occurrences list.
 * Earliest active or future occurrence wins; only falls back after all sessions end.
 */
export function getPrimaryOccurrence<T extends Occurrence>(event: { occurrences?: T[] }, currentDate = new Date()): T | null {
  const occurrences = event.occurrences;
  if (!occurrences || occurrences.length === 0) {
    return null;
  }
  const active = occurrences.filter(o => isActiveOrUpcomingOccurrence(o, currentDate.getTime()));
  const pool = active.length > 0 ? active : occurrences;
  const sorted = [...pool].sort((a, b) => new Date(a.dtstart_utc).getTime() - new Date(b.dtstart_utc).getTime());
  return sorted[0] || null;
}

/** Compact time-until label in the reader's language ("3d 4h", "15h 34m", "12m"); null once the start has passed. */
export function formatCountdown(startMs: number, nowMs: number, locale: string): string | null {
  const diff = startMs - nowMs;
  if (diff <= 0) return null;
  const totalMinutes = Math.floor(diff / 60_000);
  const days = Math.floor(totalMinutes / 1440);
  const hours = Math.floor((totalMinutes % 1440) / 60);
  const minutes = totalMinutes % 60;
  const label = (value: number, unit: "day" | "hour" | "minute") => unitFormat(locale, unit, "narrow").format(value);
  if (days > 0) return `${label(days, "day")} ${label(hours, "hour")}`;
  if (hours > 0) return `${label(hours, "hour")} ${label(minutes, "minute")}`;
  return label(minutes, "minute");
}

/**
 * Whole minutes until an event's next start, when it is at most the control
 * box's starts-in window away (rounded up, so a start a few seconds away reads
 * one minute). Null while an occurrence is on, once it is over, and for a next
 * start further out: those cards show Live, Past or no countdown. A day without
 * an hour has no start to count down to.
 */
export function minutesUntilSoonStart(
  event: { occurrences?: Occurrence[] },
  timeZone: string,
  nowMs: number,
): number | null {
  const primary = getPrimaryOccurrence(event, new Date(nowMs));
  if (!primary?.dtstart_utc || daysWithoutHour(primary, timeZone)) return null;
  const untilMs = Date.parse(primary.dtstart_utc) - nowMs;
  if (!(untilMs > 0 && untilMs <= controlBox.eventDiscovery.startsInWindowMs)) return null;
  return Math.ceil(untilMs / 60_000);
}

const unitFormats = new Map<string, Intl.NumberFormat>();

function unitFormat(locale: string, unit: "day" | "hour" | "minute", unitDisplay: "narrow" | "short"): Intl.NumberFormat {
  const key = `${locale}|${unit}|${unitDisplay}`;
  let formatter = unitFormats.get(key);
  if (!formatter) {
    formatter = new Intl.NumberFormat(dateLocales(locale), { style: "unit", unit, unitDisplay });
    unitFormats.set(key, formatter);
  }
  return formatter;
}

/**
 * The time left in a card's "Starts in" badge, in the reader's language and
 * short enough to share a phone card's top edge with the NEW badge in every
 * locale: "45 min" under an hour, else whole hours, rounded down ("2h").
 */
export function formatStartsIn(minutes: number, locale: string): string {
  const total = Math.max(1, Math.ceil(minutes));
  if (total < 60) return unitFormat(locale, "minute", "short").format(total);
  return unitFormat(locale, "hour", "narrow").format(Math.floor(total / 60));
}

/** Whether an event is on right now. A day without an hour never is: nobody knows when on that day it starts. */
export function isEventHappeningNow(
  event: { occurrences?: Occurrence[] },
  currentDate: Date = new Date()
): boolean {
  const primary = getPrimaryOccurrence(event, currentDate);
  if (!primary?.dtstart_utc || primary.day_ends_utc) return false;

  const start = new Date(primary.dtstart_utc);
  if (Number.isNaN(start.getTime())) return false;

  const now = currentDate.getTime();
  if (now < start.getTime()) return false;

  // An event with no end time is treated as running for the same window the
  // feed already keeps it visible for, rather than never counting as live.
  if (!primary.dtend_utc) {
    return now - start.getTime() <= controlBox.eventDiscovery.eventWithoutEndVisibilityMs;
  }

  const end = new Date(primary.dtend_utc);
  if (Number.isNaN(end.getTime())) return false;
  return now <= end.getTime();
}

/** When the "new" window starts: the New filters keep what became new since then. */
export function newlyAddedSince(currentDate: Date = new Date()): string {
  return new Date(currentDate.getTime() - controlBox.eventDiscovery.newEventWindowMs).toISOString();
}

/** Whether `at` falls in the "new" window, the last `new_event_window_hours`. No known time never does. */
export function isWithinNewWindow(at: string | null | undefined, currentDate: Date = new Date()): boolean {
  const ageMs = currentDate.getTime() - Date.parse(at ?? "");
  return ageMs >= 0 && ageMs <= controlBox.eventDiscovery.newEventWindowMs;
}

interface ListingTimes {
  /** When its club announced it (the API's `announced_at`): what "New" counts from. */
  announcedAt: string | null | undefined;
  addedAt: string | null | undefined;
  updatedAt: string | null | undefined;
}

/**
 * The one recency badge a card shows, or undefined. "New" is only what was
 * announced within the window (Tony, 2026-12-23): a post we found a day late is
 * not new. It wins over "Updated", a change within the window to a listing added
 * before it, so what we added within the window is never called updated either.
 */
export function getRecencyBadge(
  { announcedAt, addedAt, updatedAt }: ListingTimes,
  currentDate: Date = new Date(),
): "new" | "updated" | undefined {
  if (isWithinNewWindow(announcedAt, currentDate)) return "new";
  if (isWithinNewWindow(updatedAt, currentDate) && !isWithinNewWindow(addedAt, currentDate)) return "updated";
  return undefined;
}

/**
 * Languages whose longest weekday and date ("понедельник, 22 марта") do not fit
 * a card on a small phone, which would cut off the month.
 */
const SHORT_WEEKDAY_LANGUAGES = new Set(["de", "el", "kn", "ml", "pl", "pt", "ru", "te", "th", "uk", "vi"]);

/**
 * Format an event date for compact card display.
 * Today and tomorrow use localized relative labels; later dates use the full
 * localized weekday wherever it fits, so cards never abbreviate Monday to Mon,
 * for example.
 */
export function formatCardDate(
  event: { occurrences?: Occurrence[] },
  timeZone: string,
  locale: string = "en-US",
  currentDate: Date = new Date(),
): string {
  const primary = getPrimaryOccurrence(event, currentDate);
  if (primary && primary.dtstart_utc) {
    const date = new Date(primary.dtstart_utc);
    if (Number.isNaN(date.getTime())) return "";

    const formatRelativeDate = (offset: 0 | 1): string => {
      const label = relativeTimeFormat(locale, "auto").format(offset, "day");
      return `${label.charAt(0).toLocaleUpperCase(locale)}${label.slice(1)}`;
    };

    const day = schoolCalendarDate(date, timeZone);
    const today = schoolCalendarDate(currentDate, timeZone);
    if (sameDay(day, today)) return formatRelativeDate(0);
    if (sameDay(day, addCalendarDays(today, 1))) return formatRelativeDate(1);

    return dateTimeFormat(locale, {
      weekday: SHORT_WEEKDAY_LANGUAGES.has(locale) ? "short" : "long",
      month: "short",
      day: "numeric",
      timeZone,
    }).format(date);
  }
  return "";
}

/**
 * Format compact school-local time ranges (e.g., "12:30-3:00 PM"). Empty for a
 * day without an hour, and "Jan 27-Feb 2" for several of them.
 */
export function formatCardTime(event: {
  occurrences?: Occurrence[];
}, timeZone: string, locale = "en-US", currentDate: Date = new Date()): string {
  const primary = getPrimaryOccurrence(event, currentDate);
  if (primary && primary.dtstart_utc) {
    const start = new Date(primary.dtstart_utc);
    const parsedEnd = primary.dtend_utc ? new Date(primary.dtend_utc) : null;
    const end = parsedEnd && parsedEnd.getTime() >= start.getTime() ? parsedEnd : null;
    
    if (!Number.isFinite(start.getTime())) return "";
    const plainRange = (range: string) => range.replace(/\s*[\u2013\u2014]\s*/g, "-").replace(/[\u2009\u202f]/g, " ");
    const days = daysWithoutHour(primary, timeZone);
    if (days) {
      if (!end || days.first === days.last) return "";
      const dayFormat = dateTimeFormat(locale, { month: "short", day: "numeric", timeZone });
      return plainRange(dayFormat.formatRange(start, new Date(end.getTime() - 1)));
    }
    const crossesOffset = end && formatInTimeZone(start, timeZone, "XXX") !== formatInTimeZone(end, timeZone, "XXX");
    const formatter = dateTimeFormat(locale, {
      hour: "numeric", minute: "2-digit", timeZone, ...(crossesOffset
        ? { timeZoneName: "short" as const } : {}),
      ...(end && !sameDay(schoolCalendarDate(start, timeZone), schoolCalendarDate(end, timeZone))
        ? { month: "short", day: "numeric" } as const : {}),
    });
    if (!end) return formatter.format(start);
    // Intl can collapse distinct instants in a repeated DST hour into one time.
    if (crossesOffset) {
      return `${formatter.format(start)}-${formatter.format(end)}`;
    }
    return plainRange(formatter.formatRange(start, end));
  }
  return '';
}

/** An event's date and time in one line ("Monday, May 25, 6:00-7:00 PM"), or its day alone when nobody gave an hour. */
export function formatCardWhen(
  event: { occurrences?: Occurrence[] },
  timeZone: string,
  locale: string = "en-US",
  currentDate: Date = new Date(),
): string {
  return [
    formatCardDate(event, timeZone, locale, currentDate),
    formatCardTime(event, timeZone, locale, currentDate),
  ].filter(Boolean).join(", ");
}

export const addCalendarDays = (date: Date, days: number): Date =>
  new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate() + days));

/** Sunday that closes the Monday-to-Sunday week containing `date`. */
function endOfWeek(date: Date): Date {
  return addCalendarDays(date, (7 - date.getUTCDay()) % 7);
}

/** Monday that opens the Monday-to-Sunday week containing `date`. */
function startOfWeek(date: Date): Date {
  return addCalendarDays(date, date.getUTCDay() === 0 ? -6 : 1 - date.getUTCDay());
}

/**
 * Place an event in the feed's date sections. Returns `null` for events that
 * already ended, which the feed drops.
 */
export function getEventDateSection(
  event: {
    occurrences?: Occurrence[];
  },
  timeZone: string,
  currentDate: Date = new Date()
): EventDateSection | null {
  if (!hasActiveEventOccurrence(event, currentDate.getTime())) return null;

  const primary = getPrimaryOccurrence(event, currentDate);
  const rawStart = primary?.dtstart_utc;
  if (!rawStart) return null;

  const parsedStart = new Date(rawStart);
  if (Number.isNaN(parsedStart.getTime())) return null;

  // Read the same visibility rule the filter uses: an occurrence with no end
  // time runs until its visibility window closes. Deriving the end any other
  // way lets an event be counted as upcoming but land in no section, which
  // renders an empty feed under a non-zero count.
  const visibleUntilMs = occurrenceVisibleUntilMs(primary);
  const startDate = schoolCalendarDate(parsedStart, timeZone);
  const endDate =
    visibleUntilMs === null ? startDate : schoolCalendarDate(visibleUntilMs, timeZone);
  const todayDate = schoolCalendarDate(currentDate, timeZone);
  const tomorrowDate = addCalendarDays(todayDate, 1);

  // Multi-day events surface in the earliest section they are still running in.
  if (todayDate >= startDate && todayDate <= endDate) return { kind: "today" };
  if (
    (tomorrowDate >= startDate && tomorrowDate <= endDate) ||
    sameDay(startDate, tomorrowDate)
  ) {
    return { kind: "tomorrow" };
  }
  if (endDate < todayDate) return null;

  // The current week's section starts the day after tomorrow so it never
  // repeats what the Today and Tomorrow sections already show.
  const thisWeekEnd = endOfWeek(todayDate);
  const thisWeekStart = addCalendarDays(todayDate, 2);
  if (startDate <= thisWeekEnd) {
    return thisWeekStart > thisWeekEnd
      ? null
      : { kind: "range", startMs: thisWeekStart.getTime(), endMs: thisWeekEnd.getTime() };
  }

  return {
    kind: "range",
    startMs: startOfWeek(startDate).getTime(),
    endMs: endOfWeek(startDate).getTime(),
  };
}

/** Stable identity for a section, used to bucket and order events. */
export function eventDateSectionKey(section: EventDateSection): string {
  return section.kind === "range" ? `range:${section.startMs}` : section.kind;
}

/** Today and Tomorrow always lead; week ranges follow in chronological order, and Past closes the list. */
export function eventDateSectionOrder(section: EventDateSection): number {
  if (section.kind === "today") return -2;
  if (section.kind === "tomorrow") return -1;
  if (section.kind === "past") return Number.POSITIVE_INFINITY;
  return section.startMs;
}

/**
 * "Sun Jul 26 - Sun Aug 2" (single day collapses to one label), each day in the
 * language's own order; English does without its comma.
 */
export function formatEventDateSectionRange(
  startMs: number,
  endMs: number,
  t: (key: string, opts?: Record<string, unknown>) => string,
  locale: string
): string {
  const formatter = dateTimeFormat(locale, {
    timeZone: "UTC",
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  const formatDay = (ms: number): string => {
    const day = formatter.format(new Date(ms));
    return locale.toLowerCase().startsWith("en") ? day.replace(",", "") : day;
  };

  const start = formatDay(startMs);
  const end = formatDay(endMs);
  return start === end ? start : t("events.dateSections.range", { start, end });
}

/** One occurrence of an event as `formatCardWhen` writes it. */
export function formatOccurrence(
  occurrence: { dtstart_utc: string; dtend_utc?: string | null },
  timeZone: string,
  locale: string = "en-US",
  currentDate: Date = new Date(),
): string {
  return formatCardWhen({ occurrences: [occurrence] }, timeZone, locale, currentDate);
}

/** A day of the month as a sentence says it: "15th" in English, "1er" in French, else the number in the language's own digits. */
export function formatDayOfMonth(day: number, language: string): string {
  if (day === 1 && language.toLowerCase().startsWith("fr")) return "1er";
  if (!language.toLowerCase().startsWith("en")) {
    return new Intl.NumberFormat(language).format(day);
  }
  const remainder100 = day % 100;
  if (remainder100 >= 11 && remainder100 <= 13) {
    return `${day}th`;
  }
  const suffix = { 1: "st", 2: "nd", 3: "rd" }[day % 10] ?? "th";
  return `${day}${suffix}`;
}

/** A calendar day ("2026-11-24") as "Tuesday, November 24, 2026", read at noon so no time zone moves it. */
export function formatCalendarDay(day: string, language: string, options?: Intl.DateTimeFormatOptions): string {
  return dateTimeFormat(language, { weekday: "long", month: "long", day: "numeric", year: "numeric", ...options })
    .format(new Date(`${day}T12:00:00`));
}
