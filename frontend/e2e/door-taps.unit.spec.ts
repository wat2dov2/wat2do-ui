import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import { MutationObserver, QueryClient, type MutationObserverOptions } from "@tanstack/react-query";
import ts from "typescript";
import * as ticketDesk from "../src/features/tickets/lib/ticketDesk";
import type { DoorTap } from "../src/features/tickets/lib/ticketDesk";
import type { ApiEventTicketDeskResponse, ApiTicketAttendee, ApiTicketCheckInResponse } from "../src/shared/generated";
import { queryKeys } from "../src/shared/lib/queryKeys";
import { ApiError, getApiErrorMessage, isApiError } from "../src/shared/services/apiClient";

const { withDoorTaps } = ticketDesk;
const EVENT_ID = 42;
const TAPPED_AT = "2030-11-20T23:05:00.000Z";

const attendee = (code: string, overrides: Partial<ApiTicketAttendee> = {}): ApiTicketAttendee => ({
  id: `ticket-${code}`, code, status: "valid", event_date_id: "date-1", holder_name: code, holder_email: `${code}@example.com`,
  issued_at: "2030-11-01T12:00:00Z", checked_in_at: null, refunded_at: null, amount_cents: 0,
  refund_requested_at: null, refund_request_note: null, refund_declined_at: null, ...overrides,
});
const desk = (attendees: ApiTicketAttendee[]): ApiEventTicketDeskResponse => {
  const checkedIn = (dateId?: string) =>
    attendees.filter((row) => row.checked_in_at && (!dateId || row.event_date_id === dateId)).length;
  return {
    ticketing: {} as ApiEventTicketDeskResponse["ticketing"],
    issued: attendees.length, checked_in: checkedIn(), refunded: 0, revenue_cents: 0, attendees,
    dates: ["date-1", "date-2"].map((event_date_id) => ({
      event_date_id, dtstart_utc: "2030-11-20T23:00:00Z", issued: attendees.length, checked_in: checkedIn(event_date_id), remaining: null,
    })),
  };
};
const tap = (code: string, checkedIn = true): DoorTap => ({ code, checkedIn, holderName: code, tappedAt: TAPPED_AT });
const admitted = (shown: ApiEventTicketDeskResponse) => shown.attendees.filter((row) => row.checked_in_at).map((row) => row.code);

test("a tap shows on its row and in the counts, and the server's list stays as it was", () => {
  const server = desk([attendee("maya"), attendee("daniel", { event_date_id: "date-2" }), attendee("priya", { checked_in_at: TAPPED_AT })]);
  const shown = withDoorTaps(server, [tap("daniel"), tap("priya", false)]);
  expect(admitted(shown)).toEqual(["daniel"]);
  expect(shown.checked_in).toBe(1);
  expect(shown.dates.map((date) => date.checked_in)).toEqual([0, 1]);
  expect(admitted(server)).toEqual(["priya"]);
});

test("a tap the list already has, a refunded ticket and an unknown code change nothing", () => {
  const server = desk([attendee("maya", { checked_in_at: "2030-11-20T22:00:00Z" }), attendee("leo", { status: "refunded" })]);
  expect(withDoorTaps(server, [tap("maya"), tap("leo"), tap("nobody")])).toEqual(server);
});

/** The door list's check-in as the page builds it, against a server whose answers the test gives. */
function door(attendees: ApiTicketAttendee[]) {
  const client = new QueryClient();
  const deskKey = queryKeys.tickets.desk(EVENT_ID);
  client.setQueryData(deskKey, desk(attendees));
  const answers = new Map<string, { resolve: (answer: ApiTicketCheckInResponse) => void; reject: (error: Error) => void }>();
  const toasts: { title?: string; description?: string }[] = [];
  let options: MutationObserverOptions<ApiTicketCheckInResponse, Error, DoorTap> = {};
  const modules: Record<string, unknown> = {
    react: { useMemo: (build: () => unknown) => build(), useState: (value: unknown) => [value, () => undefined] },
    "@tanstack/react-query": {
      useQueryClient: () => client,
      useMutation: (given: typeof options) => { options = given; return {}; },
    },
    "react-i18next": { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) },
    "@/features/tickets/api/tickets.api": {
      setTicketCheckIn: (_eventId: number, code: string) =>
        new Promise((resolve, reject) => { answers.set(code, { resolve, reject }); }),
    },
    "@/features/tickets/lib/ticketDesk": ticketDesk,
    "@/features/tickets/lib/ticketFormat": { formatClock: () => "6:00 PM" },
    "@/shared/hooks/use-toast": { toast: (shown: object) => toasts.push(shown) },
    "@/shared/lib/queryKeys": { queryKeys },
    "@/shared/services/apiClient": { getApiErrorMessage, isApiError },
  };
  const source = readFileSync(new URL("../src/features/tickets/hooks/useTickets.ts", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS },
  });
  const exports = {} as { useDoorListCheckIn: (eventId: number) => unknown };
  runInNewContext(outputText, {
    exports, Promise, Set, require: (id: string) => modules[id] ?? createRequire(import.meta.url)("node:util"),
  });
  exports.useDoorListCheckIn(EVENT_ID);
  const observer = new MutationObserver(client, options);
  const waiting = () =>
    client.getMutationCache().findAll({ mutationKey: options.mutationKey, status: "pending" })
      .map((mutation) => mutation.state.variables as DoorTap);
  return {
    toasts,
    press: (pressed: DoorTap) => { void observer.mutate(pressed).catch(() => undefined); },
    answer: async (code: string, result: ApiTicketCheckInResponse["result"], row: ApiTicketAttendee | null) => {
      answers.get(code)!.resolve({ result, attendee: row });
      await expect.poll(() => waiting().some((pending) => pending.code === code)).toBe(false);
    },
    fail: async (code: string, error: Error) => {
      answers.get(code)!.reject(error);
      await expect.poll(() => waiting().some((pending) => pending.code === code)).toBe(false);
    },
    asked: () => [...answers.keys()],
    shown: () => admitted(withDoorTaps(client.getQueryData<ApiEventTicketDeskResponse>(deskKey)!, waiting())),
  };
}

test("two quick taps on different people both go through, and one refused leaves the other in", async () => {
  const list = door([attendee("maya"), attendee("daniel")]);
  list.press(tap("maya"));
  list.press(tap("daniel"));
  expect(list.shown()).toEqual(["maya", "daniel"]);
  await expect.poll(list.asked).toEqual(["maya", "daniel"]);
  await list.answer("maya", "wrong_date", attendee("maya"));
  expect(list.shown()).toEqual(["daniel"]);
  expect(list.toasts).toEqual([{ title: "maya", description: "tickets.door.results.wrong_date", variant: "destructive" }]);
  await list.answer("daniel", "checked_in", attendee("daniel", { checked_in_at: "2030-11-20T23:05:01Z" }));
  expect(list.shown()).toEqual(["daniel"]);
  expect(list.toasts).toHaveLength(1);
});

test("a ticket already checked in at another phone shows as the server has it, and says since when", async () => {
  const list = door([attendee("maya")]);
  list.press(tap("maya"));
  await expect.poll(list.asked).toEqual(["maya"]);
  await list.answer("maya", "already_checked_in", attendee("maya", { checked_in_at: "2030-11-20T23:00:00Z" }));
  expect(list.shown()).toEqual(["maya"]);
  expect(list.toasts).toMatchObject([{
    title: "maya", description: "tickets.door.results.already_checked_in · tickets.door.checkedInAt",
  }]);
});

test("an undo shows at once, and one that never reached the server puts the person back in", async () => {
  const list = door([attendee("maya", { checked_in_at: "2030-11-20T23:00:00Z" })]);
  list.press(tap("maya", false));
  expect(list.shown()).toEqual([]);
  await expect.poll(list.asked).toEqual(["maya"]);
  await list.fail("maya", new TypeError("Failed to fetch"));
  expect(list.shown()).toEqual(["maya"]);
  expect(list.toasts).toMatchObject([{ title: "maya", description: "tickets.errors.generic" }]);
});

test("a server error keeps the server's own words", async () => {
  const list = door([attendee("maya")]);
  list.press(tap("maya"));
  await expect.poll(list.asked).toEqual(["maya"]);
  await list.fail("maya", new ApiError(403, { detail: "Only this club's team can do that" }));
  expect(list.shown()).toEqual([]);
  expect(list.toasts).toMatchObject([{ description: "Only this club's team can do that" }]);
});
