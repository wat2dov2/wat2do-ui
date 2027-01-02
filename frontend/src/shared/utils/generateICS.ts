import type { Event } from "@/shared/types";
import { addCalendarDays, daysWithoutHour, getPrimaryOccurrence } from "@/shared/utils/date";

function toICSDate(isoString: string): string {
  return isoString.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
}

function escapeICS(text: string): string {
  return text.replace(/[\\;,]/g, "\\$&").replace(/\n/g, "\\n");
}

/**
 * When a calendar entry is: two instants, or whole days when nobody gave an hour,
 * which calendars show as all day. Whole days end on the day after the last.
 */
function calendarDates(event: Event, timeZone: string): { start: string; end: string | null; allDay: boolean } | null {
  const primary = getPrimaryOccurrence(event);
  if (!primary?.dtstart_utc) return null;
  const days = daysWithoutHour(primary, timeZone);
  if (days) {
    const after = addCalendarDays(new Date(days.last), 1).toISOString().slice(0, 10);
    return { start: toICSDate(days.first), end: toICSDate(after), allDay: true };
  }
  const { dtstart_utc: start, dtend_utc: end } = primary;
  return { start: toICSDate(start), end: end ? toICSDate(end) : null, allDay: false };
}

export function generateICS(event: Event, timeZone: string): string {
  const now = toICSDate(new Date().toISOString());
  const dates = calendarDates(event, timeZone);
  const type = dates?.allDay ? ";VALUE=DATE" : "";
  const lines = [
    "BEGIN:VCALENDAR",
    "VERSION:2.0",
    "PRODID:-//wat2do//EN",
    "BEGIN:VEVENT",
    `UID:event-${event.id}@wat2do`,
    `DTSTAMP:${now}`,
    `SUMMARY:${escapeICS(event.title)}`,
    ...(event.description ? [`DESCRIPTION:${escapeICS(event.description)}`] : []),
    `LOCATION:${escapeICS(event.location)}`,
    ...(dates ? [`DTSTART${type}:${dates.start}`] : []),
    ...(dates?.end ? [`DTEND${type}:${dates.end}`] : []),
    "END:VEVENT",
    "END:VCALENDAR",
  ];

  return lines.join("\r\n");
}

export function downloadICS(event: Event, timeZone: string): void {
  const icsContent = generateICS(event, timeZone);
  const blob = new Blob([icsContent], { type: "text/calendar;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = `${event.title.replace(/[^a-zA-Z0-9]/g, "_")}.ics`;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  URL.revokeObjectURL(url);
}

export function buildGoogleCalendarUrl(event: Event, timeZone: string): string {
  const params = new URLSearchParams({
    action: "TEMPLATE",
    text: event.title,
  });

  if (event.description) {
    params.set("details", event.description);
  }
  if (event.location) {
    params.set("location", event.location);
  }
  const dates = calendarDates(event, timeZone);
  if (dates) {
    params.set("dates", `${dates.start}/${dates.end ?? dates.start}`);
  }

  return `https://calendar.google.com/calendar/render?${params.toString()}`;
}

export function openGoogleCalendar(event: Event, timeZone: string): void {
  window.open(buildGoogleCalendarUrl(event, timeZone), "_blank", "noopener,noreferrer");
}
