import type { ApiEventTicketDeskResponse, ApiTicketAttendee } from "@/shared/generated";

/** One tap in the door list: check this ticket in, or undo it. */
export interface DoorTap {
  code: string;
  checkedIn: boolean;
  holderName: string;
  /** When it was tapped, the row's check-in time until the server says its own. */
  tappedAt: string;
}

const isAdmitted = (attendee: ApiTicketAttendee): boolean =>
  attendee.status === "valid" && attendee.checked_in_at != null;

/** The desk with one attendee's row replaced, and its checked-in counts moved with it. */
export function withAttendee(
  desk: ApiEventTicketDeskResponse,
  updated: ApiTicketAttendee,
): ApiEventTicketDeskResponse {
  const current = desk.attendees.find((attendee) => attendee.id === updated.id);
  if (!current) return desk;
  const change = Number(isAdmitted(updated)) - Number(isAdmitted(current));
  return {
    ...desk,
    checked_in: desk.checked_in + change,
    dates: desk.dates.map((date) =>
      date.event_date_id === updated.event_date_id ? { ...date, checked_in: date.checked_in + change } : date,
    ),
    attendees: desk.attendees.map((attendee) => (attendee.id === updated.id ? updated : attendee)),
  };
}

/**
 * The desk as the door sees it: the server's list, with the taps it has not
 * answered yet already showing. The list itself is never changed, so a tap the
 * server refuses only has to be dropped, and taps on different people never
 * undo each other.
 */
export function withDoorTaps(desk: ApiEventTicketDeskResponse, taps: readonly DoorTap[]): ApiEventTicketDeskResponse {
  return taps.reduce((shown, { code, checkedIn, tappedAt }) => {
    const attendee = shown.attendees.find((candidate) => candidate.code === code);
    if (attendee?.status !== "valid" || isAdmitted(attendee) === checkedIn) return shown;
    return withAttendee(shown, { ...attendee, checked_in_at: checkedIn ? tappedAt : null });
  }, desk);
}
