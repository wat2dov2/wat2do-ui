import { expect, test } from "@playwright/test";
import { pastPositionsQueryOptions } from "../src/features/positions/api/positions.api";
import { filterPositions } from "../src/features/positions/api/positionService";
import type { Position } from "../src/shared/types";

const filters = { search: "", positionType: "all" as const, addedSince: null, past: false };
const TORONTO = "America/Toronto";
const now = Date.parse("2026-09-30T12:00:00Z");
const position = (added_at: string, deadline_date: string | null = null) => ({
  id: 1, title: "Design lead", description: "Join our team", position_type: "committee",
  is_active: true, added_at, announced_at: added_at, deadline_date,
}) as Position;

test("cached roles without a deadline disappear after four calendar months without inventing deadlines", () => {
  const stale = position("2026-05-30T11:59:59Z");
  const boundary = position("2026-05-30T12:00:00Z");
  expect(filterPositions([stale, boundary], filters, TORONTO, now)).toEqual([boundary]);
  expect(stale.deadline_date).toBeNull();
  expect(boundary.deadline_date).toBeNull();
});

test("known deadlines keep their own expiry rather than inheriting the undated age limit", () => {
  const open = position("2026-01-01T00:00:00Z", "2026-10-01");
  const closed = position("2026-09-01T00:00:00Z", "2026-09-29");
  expect(filterPositions([open, closed], filters, TORONTO, now)).toEqual([open]);
});

test("a position due today stays until its school's midnight, not UTC's", () => {
  const due = position("2026-12-01T00:00:00Z", "2026-12-23");
  const listed = (instant: string, timeZone: string) => filterPositions([due], filters, timeZone, Date.parse(instant)).length === 1;
  // 7:30 PM, 11:30 PM, then 12:30 AM in Toronto.
  expect(listed("2026-12-24T00:30:00Z", TORONTO)).toBe(true);
  expect(listed("2026-12-24T04:30:00Z", TORONTO)).toBe(true);
  expect(listed("2026-12-24T05:30:00Z", TORONTO)).toBe(false);
  // The same instant is still the 23rd in Vancouver.
  expect(listed("2026-12-24T05:30:00Z", "America/Vancouver")).toBe(true);
});

test("a position with an exact deadline leaves the list at that time, so none is listed as closed", () => {
  const due = { ...position("2026-12-01T00:00:00Z", "2026-12-23"), deadline_at: "2026-12-23T22:00:00Z" } as Position;
  const listed = (instant: string) => filterPositions([due], filters, TORONTO, Date.parse(instant)).length === 1;
  // 4:59 PM, then 5 PM in Toronto on the day it is due.
  expect(listed("2026-12-23T21:59:00Z")).toBe(true);
  expect(listed("2026-12-23T22:00:00Z")).toBe(false);
});

test("four-month expiry clamps short months and keeps the same UTC instant across DST", () => {
  const instant = Date.parse("2026-06-30T12:00:00Z");
  const before = position("2026-02-28T11:59:59Z");
  const boundary = position("2026-02-28T12:00:00Z");
  expect(filterPositions([before, boundary], filters, TORONTO, instant)).toEqual([boundary]);
});

test("cached position search, role type and arrival filters compose without mutating the directory", () => {
  const directory = [
    { ...position("2026-08-01T12:00:00Z", "2026-09-01"), title: "Design Lead", description: "Lead student campaigns." },
    { ...position("2026-08-02T12:00:00Z", "2026-09-05"), id: 2, title: "Operations Assistant", description: "Support room bookings.", position_type: "staff" as const },
  ];
  const filterTime = Date.parse("2026-08-02T18:00:00Z");
  expect(filterPositions(directory, { ...filters, search: "DESIGN" }, TORONTO, filterTime).map(item => item.id)).toEqual([1]);
  expect(filterPositions(directory, { ...filters, search: "room bookings" }, TORONTO, filterTime).map(item => item.id)).toEqual([2]);
  expect(filterPositions(directory, { ...filters, positionType: "staff" }, TORONTO, filterTime).map(item => item.id)).toEqual([2]);
  expect(filterPositions(directory, { ...filters, addedSince: "2026-08-01T18:00:00Z" }, TORONTO, filterTime).map(item => item.id)).toEqual([2]);
  // New counts from the post, not from the day we found it; a role with no known post time is never new.
  const found = (announced_at: string | null) => filterPositions([{ ...directory[1], announced_at }], { ...filters, addedSince: "2026-08-01T18:00:00Z" }, TORONTO, filterTime);
  expect(found("2026-08-01T17:00:00Z")).toEqual([]);
  expect(found(null)).toEqual([]);
  expect(filterPositions(directory, filters, TORONTO, Date.parse("2026-09-06T12:00:00Z"))).toEqual([]);
  expect(directory.map(item => item.id)).toEqual([1, 2]);
});

test("past positions are exactly the ones the open list leaves out, under the same filters", () => {
  const directory = [
    { ...position("2026-09-01T00:00:00Z", "2026-10-01"), id: 1 },
    { ...position("2026-09-01T00:00:00Z", "2026-09-29"), id: 2 },
    // Filled before its deadline.
    { ...position("2026-09-01T00:00:00Z", "2026-10-05"), id: 3, is_active: false },
    // No deadline, and older than an open one may be.
    { ...position("2026-05-01T00:00:00Z"), id: 4 },
    { ...position("2026-09-01T00:00:00Z", "2026-09-10"), id: 5, title: "Treasurer", position_type: "executive" as const },
  ];
  const ids = (extra: Partial<typeof filters> & { positionType?: Position["position_type"] }) =>
    filterPositions(directory, { ...filters, ...extra }, TORONTO, now).map((item) => item.id);
  expect(ids({})).toEqual([1]);
  expect(ids({ past: true })).toEqual([2, 3, 4, 5]);
  expect(ids({ past: true, search: "treasurer" })).toEqual([5]);
  expect(ids({ past: true, positionType: "committee" })).toEqual([2, 3, 4]);
});

test("the past read is narrowed only by what the API matches as the site does", () => {
  const sent = (search: string, positionType: Position["position_type"] | "all" = "all") =>
    pastPositionsQueryOptions("uwaterloo", { search, positionType }).queryKey.at(-1);
  expect(sent("")).toEqual({});
  expect(sent(" design lead ", "committee")).toEqual({ search: "design lead", positionType: "committee" });
  // The API drops punctuation, so it would look for "cofounder".
  expect(sent("co.founder")).toEqual({});
  // Longer than the API takes: a prefix keeps every match.
  expect(sent(`${"a".repeat(199)} bc`)).toEqual({ search: "a".repeat(199) });
});
