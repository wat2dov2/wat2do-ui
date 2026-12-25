import { isActiveOrUpcomingOccurrence, getPrimaryOccurrence, toLocalDateTimeInput, type Occurrence } from "@/shared/utils/date";

const DAY_MS = 86_400_000;

/**
 * When a shared event is, in words that stay true: a link preview or a message
 * is read long after it was sent, so it never says "today" as the site does.
 */
export interface EventShareWhen {
  /** "Dec 8", or "Sep 15-17" for an event that runs over days. */
  day: string;
  /** "Tuesday · 10:00 AM-3:00 PM", what goes beside the day. */
  detail: string;
  /** "Tue, Dec 8 · 10:00 AM-3:00 PM", the whole of it on one line. */
  line: string;
  /** How many more dates are still to come after this one. */
  moreDates: number;
}

/** Intl sets ranges with en dashes and thin spaces; the site writes "10:00 AM-3:00 PM". */
function plainRange(range: string): string {
  return range.replace(/[\u2009\u202f\u00a0]/g, " ").replace(/\s*[\u2013\u2014]\s*/g, "-");
}

/** "Sep 15-17", but "Aug 20 - Sep 3" when each end names its month. */
function plainDayRange(range: string): string {
  const days = plainRange(range).replace(/,? \d{4}/g, "");
  return (days.match(/\p{L}{2,}/gu)?.length ?? 0) > 1 ? days.replace("-", " - ") : days;
}

/** An event with no start time is stored at local midnight, and one with no end time ends at a day's end. */
function statedTime(instant: Date, timeZone: string): boolean {
  return !["00:00", "23:59"].includes(toLocalDateTimeInput(instant, timeZone).slice(11, 16));
}

/** A date as its language writes it: French makes the first of a month an ordinal, which Intl does not. */
function plainDate(date: string, locale: string): string {
  return locale.startsWith("fr") ? date.replace(/(?<!\d)1(?=[\s-])/g, "1er") : date;
}

function sentenceCase(text: string, locale: string): string {
  return `${text.charAt(0).toLocaleUpperCase(locale)}${text.slice(1)}`;
}

/** The date an event's page leads with as of `now`, on its school's clock, or null when it has none. */
export function describeEventWhen(
  event: { occurrences?: Occurrence[] },
  timeZone: string,
  locale: string,
  now: Date = new Date(),
): EventShareWhen | null {
  const occurrence = getPrimaryOccurrence(event, now);
  const start = new Date(occurrence?.dtstart_utc ?? Number.NaN);
  if (!occurrence || Number.isNaN(start.getTime())) return null;
  const parsedEnd = new Date(occurrence.dtend_utc ?? Number.NaN);
  const end = parsedEnd.getTime() > start.getTime() ? parsedEnd : null;

  const format = (options: Intl.DateTimeFormatOptions) => new Intl.DateTimeFormat(locale, { ...options, timeZone });
  const clock = format({ hour: "numeric", minute: "2-digit" });
  const time = (instant: Date) => plainRange(clock.format(instant));
  const moreDates = (event.occurrences ?? []).filter((other) => other !== occurrence && isActiveOrUpcomingOccurrence(other, now.getTime())
    && Date.parse(other.dtstart_utc) > start.getTime()).length;

  // Midnight ends the day before it.
  const lastMoment = end ? new Date(end.getTime() - 1) : start;
  const dayKey = (instant: Date) => toLocalDateTimeInput(instant, timeZone).slice(0, 10);
  // An evening that runs past midnight is still that evening's event.
  const overDays = dayKey(lastMoment) !== dayKey(start) && lastMoment.getTime() - start.getTime() >= DAY_MS;
  const monthDay = format({ month: "short", day: "numeric" });
  const dated = format({ weekday: "short", month: "short", day: "numeric" });

  if (overDays) {
    const weekday = format({ weekday: "short" });
    const ends = [start, lastMoment];
    const instants = [start, end!];
    const withTime = (label: string, index: number) => statedTime(instants[index], timeZone) ? `${label} ${time(instants[index])}` : label;
    return {
      day: plainDate(plainDayRange(monthDay.formatRange(start, lastMoment)), locale),
      detail: ends.map((instant, index) => withTime(sentenceCase(weekday.format(instant), locale), index)).join(" - "),
      line: ends.map((instant, index) => withTime(plainDate(sentenceCase(dated.format(instant), locale), locale), index)).join(" - "),
      moreDates,
    };
  }

  const sameDayEnd = end && dayKey(lastMoment) === dayKey(start);
  const times = !statedTime(start, timeZone) && (!end || !statedTime(end, timeZone)) ? null
    : !end ? time(start)
      // Intl prints both dates of a range that crosses midnight, so its two times are written apart.
      : sameDayEnd ? plainRange(clock.formatRange(start, end)) : `${time(start)}-${time(end)}`;
  return {
    day: plainDate(monthDay.format(start), locale),
    detail: [sentenceCase(format({ weekday: "long" }).format(start), locale), times].filter(Boolean).join(" · "),
    line: [plainDate(sentenceCase(dated.format(start), locale), locale), times].filter(Boolean).join(" · "),
    moreDates,
  };
}
