import eventReminder from "../../../../../backend/controlbox/event_reminder.json" with { type: "json" };
import morningEmail from "../../../../../backend/controlbox/morning_email.json" with { type: "json" };

/** When the morning email goes out and how early a reminder comes, from the numbers their senders read. */
export const EMAIL_TIMES = {
  morningHour: morningEmail.local_send_hour,
  reminderLeadMinutes: eventReminder.lead_minutes,
};

/** An hour of the day as the reader's language says it: "9 AM", "9 h"; with minutes where the hour alone is a bare number. */
export function formatHourOfDay(hour: number, language: string): string {
  const at = Date.UTC(2000, 0, 1, hour);
  const alone = new Intl.DateTimeFormat(language, { hour: "numeric", timeZone: "UTC" }).format(at);
  const text = /^\p{N}+$/u.test(alone)
    ? new Intl.DateTimeFormat(language, { timeStyle: "short", timeZone: "UTC" }).format(at)
    : alone;
  return text.replace(/^0(?=\d)/, "");
}

/** A reminder's lead time in words: "1 hour", "45 minutes". */
export function formatLeadTime(minutes: number, language: string): string {
  const inHours = minutes % 60 === 0;
  return new Intl.NumberFormat(language, {
    style: "unit",
    unit: inHours ? "hour" : "minute",
    unitDisplay: "long",
  }).format(inHours ? minutes / 60 : minutes);
}
