import { expect, test } from "@playwright/test";

import { EMAIL_TIMES, formatHourOfDay, formatLeadTime } from "../src/features/settings/lib/emailTimes";
import eventReminder from "../../backend/controlbox/event_reminder.json" with { type: "json" };
import morningEmail from "../../backend/controlbox/morning_email.json" with { type: "json" };

/** The space before AM is a narrow one in newer browsers. */
const plain = (text: string) => text.replace(/\s/g, " ");

test("sign-up names the times the emails are really sent at", () => {
  expect(EMAIL_TIMES).toEqual({
    morningHour: morningEmail.local_send_hour,
    reminderLeadMinutes: eventReminder.lead_minutes,
  });
});

test("an hour reads as the reader's language says it, never as a bare number", () => {
  expect(plain(formatHourOfDay(9, "en"))).toBe("9 AM");
  expect(plain(formatHourOfDay(17, "en"))).toBe("5 PM");
  expect(plain(formatHourOfDay(9, "fr"))).toBe("9 h");
  expect(plain(formatHourOfDay(9, "es"))).toBe("9:00");
  expect(plain(formatHourOfDay(9, "pl"))).toBe("9:00");
  expect(plain(formatHourOfDay(0, "pl"))).toBe("0:00");
});

test("a reminder's lead time is in hours when it is whole ones", () => {
  expect(formatLeadTime(60, "en")).toBe("1 hour");
  expect(formatLeadTime(120, "en")).toBe("2 hours");
  expect(formatLeadTime(45, "en")).toBe("45 minutes");
  expect(plain(formatLeadTime(60, "fr"))).toBe("1 heure");
});
