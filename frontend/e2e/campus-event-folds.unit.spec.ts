import { expect, test } from "@playwright/test";
import type { NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import { foldCampusEvents } from "../src/features/events/lib/campusEventFolds";
import { groupEventsByDateSection } from "../src/features/events/lib/eventDateSections";
import { controlBox } from "../src/shared/config/controlBox";
import type { Event } from "../src/shared/types";

const TIMEZONE = () => "America/Toronto";
// Monday, January 11, 2027, 9:00 AM in Toronto.
const NOW = new Date("2027-01-11T14:00:00Z");
const HOSTS: NonClubHosts = { campus: new Set([1]), studentGov: new Set([2]), preview: [] };
const NO_DAYS: ReadonlySet<string> = new Set();
const perDay = controlBox.eventDiscovery.campusEventsPerDay;

function event(id: number, start: string, clubId: number, cohostIds: number[] = []): Event {
  return {
    id, title: `Event ${id}`, school: "uwaterloo", club: `Club ${clubId}`, club_id: clubId,
    cohosts: cohostIds.map(cohostId => ({ id: cohostId, club_name: `Club ${cohostId}`, logo_url: null })),
    occurrences: [{ id: `${id}`, dtstart_utc: start, dtend_utc: new Date(Date.parse(start) + 3_600_000).toISOString() }],
  } as unknown as Event;
}

function fold(events: Event[], options: { hosts?: NonClubHosts | null; open?: ReadonlySet<string>; includePast?: boolean } = {}) {
  const groups = groupEventsByDateSection(events, TIMEZONE, NOW, options.includePast);
  return foldCampusEvents(groups, options.hosts === undefined ? HOSTS : options.hosts, options.open ?? NO_DAYS, TIMEZONE, NOW);
}

test("a day shows its first few campus events in time order and folds the rest under one row", () => {
  const today = Array.from({ length: perDay + 2 }, (_, index) => event(index + 1, `2027-01-11T${15 + index}:00:00Z`, 1));
  const club = event(50, "2027-01-11T23:30:00Z", 9);
  const [group] = fold([...today, club]);
  expect(group.events.map(item => item.id)).toEqual([...today.slice(0, perDay).map(item => item.id), 50]);
  expect(group.folds).toEqual([{ key: "today", first: today[perDay], count: 2 }]);

  // Opening the row brings that day's events back where their times put them, and the row stays to fold them again.
  const [opened] = fold([...today, club], { open: new Set(["today"]) });
  expect(opened.events.map(item => item.id)).toEqual([...today.map(item => item.id), 50]);
  expect(opened.folds[0].count).toBe(2);
});

test("a week's section folds each of its days on its own, by the school's calendar", () => {
  const thursday = Array.from({ length: perDay + 1 }, (_, index) => event(index + 1, `2027-01-14T${15 + index}:00:00Z`, 1));
  // 11:30 PM on Thursday in Toronto, already Friday in UTC.
  const lateThursday = event(20, "2027-01-15T04:30:00Z", 1);
  const friday = Array.from({ length: perDay }, (_, index) => event(30 + index, `2027-01-15T${15 + index}:00:00Z`, 1));
  const [week] = fold([...thursday, lateThursday, ...friday]);
  expect(week.section.kind).toBe("range");
  expect(week.events.map(item => item.id)).toEqual([...thursday.slice(0, perDay), ...friday].map(item => item.id));
  expect(week.folds.map(item => [item.first.id, item.count])).toEqual([[thursday[perDay].id, 2]]);
  const opened = fold([...thursday, lateThursday, ...friday], { open: new Set([week.folds[0].key]) })[0];
  expect(opened.events).toHaveLength(thursday.length + 1 + friday.length);
});

test("student union events are neither counted nor folded, alone or with the campus", () => {
  const union = Array.from({ length: perDay + 2 }, (_, index) => event(index + 1, `2027-01-12T${13 + index}:00:00Z`, 2, index % 2 ? [1] : []));
  const campus = Array.from({ length: perDay + 1 }, (_, index) => event(40 + index, `2027-01-12T${19 + index}:00:00Z`, 1));
  const [tomorrow] = fold([...union, ...campus]);
  expect(tomorrow.events.map(item => item.id)).toEqual([...union, ...campus.slice(0, perDay)].map(item => item.id));
  expect(tomorrow.folds.map(item => item.count)).toEqual([1]);
});

test("club events, a club's event with the campus, and past events never fold", () => {
  const clubs = Array.from({ length: perDay + 3 }, (_, index) => event(index + 1, `2027-01-12T${15 + index}:00:00Z`, 9));
  const shared = Array.from({ length: perDay + 1 }, (_, index) => event(40 + index, `2027-01-12T${15 + index}:30:00Z`, 1, [9]));
  const [tomorrow] = fold([...clubs, ...shared]);
  expect(tomorrow.folds).toEqual([]);
  expect(tomorrow.events).toHaveLength(clubs.length + shared.length);

  const past = Array.from({ length: perDay + 2 }, (_, index) => event(60 + index, `2027-01-05T${15 + index}:00:00Z`, 1));
  const [history] = fold(past, { includePast: true });
  expect(history.section.kind).toBe("past");
  expect(history.events).toHaveLength(past.length);
});

test("every other reader, and a list that asks for particular events, sees every event", () => {
  const today = Array.from({ length: perDay + 4 }, (_, index) => event(index + 1, `2027-01-11T${15 + index}:00:00Z`, 1));
  const [group] = fold(today, { hosts: null });
  expect(group.events).toHaveLength(today.length);
  expect(group.folds).toEqual([]);
});
