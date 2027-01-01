import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import { expect, test } from "@playwright/test";
import type { KeyboardEvent } from "react";
import ts from "typescript";
import { clubsByUpcomingEvents, findableClubs } from "../src/features/clubs/lib/clubSuggestions";
import type { NonClubHosts } from "../src/features/clubs/lib/nonClubHosts";
import { findableEvents } from "../src/features/events/lib/eventSuggestions";
import { closingSoonest, positionDeadlineLabel } from "../src/features/positions/lib/positionDates";
import { findablePositions } from "../src/features/positions/lib/positionSuggestions";
import type { Club, Event, EventHostScope, Position } from "../src/shared/types";
import { suggestFor } from "../src/shared/utils/searchSuggestions";

type SuggestionInputModule = typeof import("../src/shared/ui/suggestion-input");

/** A suggestion list of `count` items, its hook called anew for every key as a render would. */
function suggestionList(kind: "field" | "search", count: number) {
  const { outputText } = ts.transpileModule(readFileSync(new URL("../src/shared/ui/suggestion-input.tsx", import.meta.url), "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const module = { exports: {} as SuggestionInputModule };
  const state: unknown[] = [];
  let hook = 0;
  runInNewContext(outputText, {
    exports: module.exports,
    require: (id: string) => id === "react" ? {
      useId: () => "list",
      useMemo: (make: () => unknown) => make(),
      useState: (initial: unknown) => {
        const at = hook++;
        if (!(at in state)) state[at] = initial;
        return [state[at], (next: unknown) => { state[at] = next; }];
      },
    } : {},
  });
  const picked: unknown[] = [];
  const items = Array.from({ length: count }, (_, key) => ({ key, content: `Item ${key}` }));
  const render = () => {
    hook = 0;
    return module.exports.useSuggestionList({ items, label: "Suggestions", onSelect: (key) => { picked.push(key); } }, { kind });
  };
  /** Presses a key; true when the list took it, so the box does nothing with it. */
  const press = (key: string) => {
    let taken = false;
    const event = { key, nativeEvent: { isComposing: false }, preventDefault: () => { taken = true; } };
    render().handleKeyDown(event as unknown as KeyboardEvent<HTMLInputElement>);
    return taken;
  };
  return { render, press, picked };
}

const HOUR_MS = 3_600_000;
const NOW_MS = Date.UTC(2026, 10, 8, 16);

function event(id: number, title: string, startsInHours: number, overrides: Partial<Event> = {}): Event {
  const startMs = NOW_MS + startsInHours * HOUR_MS;
  return {
    id, title, school: "uwaterloo", club_id: id, cohosts: [], featured: false, cancelled: false,
    occurrences: [{ id: id * 10, event_id: id, dtstart_utc: new Date(startMs).toISOString(), dtend_utc: new Date(startMs + HOUR_MS).toISOString() }],
    ...overrides,
  } as Event;
}

function suggested(query: string, events: Event[], { scope = "clubs", nonClubs = null }: { scope?: EventHostScope; nonClubs?: NonClubHosts | null } = {}) {
  return suggestFor(query, findableEvents(events, NOW_MS, scope, nonClubs), []).map((item) => item.id);
}

test("the first letter already finds events by the start of any word, the titles that lead with it first", () => {
  const events = [event(1, "Salsa for Beginners", 1), event(2, "Board Games Night", 5), event(3, "Bubble Tea", 3), event(4, "Tabletop", 2)];
  // Titles that start with it come first, the soonest first in each half; "Tabletop" only holds a b.
  expect(suggested("b", events)).toEqual([3, 2, 1]);
  expect(suggested("able", events)).toEqual([]);
});

test("accents, capitals, apostrophes and punctuation never hide a match", () => {
  const events = [event(1, "Soirée Québécoise", 1), event(2, "Women's Hip-Hop Social", 2)];
  expect(suggested("SOIREE queb", events)).toEqual([1]);
  expect(suggested("womens hop", events)).toEqual([2]);
});

test("a club's name finds its events too, after the ones whose titles match", () => {
  const events = [
    event(1, "Medical School Panel", 1, { club: "UW Pre-Med Club" }),
    event(2, "Movie Night", 2, { club: "Film Club", cohosts: [{ id: 9, club_name: "Pre-Medical Society", ig: "uwpremeds" }] as Event["cohosts"] }),
    event(3, "Pre-Med Mixer", 3, { club: "Bio Society" }),
    event(4, "Chess Night", 1, { club: "Chess Club" }),
  ];
  expect(suggested("pre-med club", events)).toEqual([3, 1, 2]);
  expect(suggested("chess club", events)).toEqual([4]);
  expect(suggested("club", events)).toEqual([1, 4, 2]);
});

test("every typed word must start a word of the title or of a club's name", () => {
  const events = [event(1, "Board Games Night", 1), event(2, "Board Meeting", 2)];
  expect(suggested("night boa", events)).toEqual([1]);
  expect(suggested("board x", events)).toEqual([]);
});

test("six at most, the soonest", () => {
  const events = Array.from({ length: 9 }, (_, index) => event(index + 1, `Dance ${index}`, index + 1));
  expect(suggested("dan", events)).toEqual([1, 2, 3, 4, 5, 6]);
});

test("before anything is typed the first three starters show, and punctuation alone finds nothing", () => {
  const starters = [3, 4, 5, 1].map((id) => event(id, `Starter ${id}`, id));
  const shown = (query: string) => suggestFor(query, findableEvents(starters, NOW_MS, "clubs", null), starters).map((item) => item.id);
  expect(shown("  ")).toEqual([3, 4, 5]);
  expect(shown("!")).toEqual([]);
  expect(shown("starter 1")).toEqual([1]);
});

test("under a search box Enter searches until an arrow key reaches a suggestion", () => {
  const list = suggestionList("search", 2);
  list.render().show();
  expect(list.render().comboboxProps).toMatchObject({ role: "combobox", "aria-expanded": true, "aria-activedescendant": undefined });
  // Nothing is highlighted, so the box keeps Enter and searches for what is typed.
  expect(list.press("Enter")).toBe(false);
  expect(list.picked).toEqual([]);

  list.press("ArrowDown");
  list.press("ArrowDown");
  list.press("ArrowDown");
  expect(list.render().comboboxProps["aria-activedescendant"]).toBe("list-1");
  // Back up past the first one, the box has Enter again.
  list.press("ArrowUp");
  list.press("ArrowUp");
  expect(list.render().activeId).toBeUndefined();
  expect(list.press("Enter")).toBe(false);

  list.press("ArrowDown");
  expect(list.press("Enter")).toBe(true);
  expect(list.picked).toEqual([0]);
  expect(list.render().open).toBe(false);
});

test("in a form's field the best suggestion is highlighted from the start, so Enter picks it", () => {
  const list = suggestionList("field", 2);
  list.render().show();
  expect(list.render().comboboxProps["aria-activedescendant"]).toBe("list-0");
  expect(list.press("Enter")).toBe(true);
  expect(list.picked).toEqual([0]);
  // Closed, Enter is the form's.
  expect(list.press("Enter")).toBe(false);
  expect(suggestionList("field", 0).press("Enter")).toBe(false);
});

test("ended and cancelled events are never suggested", () => {
  const events = [event(1, "Trivia", -5), event(2, "Trivia", 3, { cancelled: true }), event(3, "Trivia", 4)];
  expect(suggested("trivia", events)).toEqual([3]);
});

test("the reader's host choice decides the suggestions as it decides the page", () => {
  const nonClubs: NonClubHosts = { campus: new Set([2]), preview: [] };
  const events = [event(1, "Swim meet", 1), event(2, "Swim lessons", 2)];
  expect(suggested("swim", events, { nonClubs })).toEqual([1]);
  expect(suggested("swim", events, { nonClubs, scope: "institutional" })).toEqual([2]);
  expect(suggested("swim", events, { nonClubs, scope: "all" })).toEqual([1, 2]);
});

function club(id: number, club_name: string, overrides: Partial<Club> = {}): Club {
  return { id, club_name, ig: null, categories: [], event_count: 0, position_count: 0, ...overrides } as Club;
}

test("clubs are found by their names and handles, in the directory's order", () => {
  const clubs = [
    club(1, "Waterloo Breakers", { ig: "uw.dance" }), club(2, "UW Dance Club", { event_count: 3 }),
    club(3, "Dance Society"), club(4, "Modern Dance Crew", { event_count: 9 }), club(5, "Chess Club", { event_count: 20 }),
  ];
  const found = (query: string) => suggestFor(query, findableClubs(clubs), []).map(({ id }) => id);
  expect(found("dance")).toEqual([3, 4, 2, 1]);
  expect(found("dance club")).toEqual([3, 4, 2, 1]);
  expect(found("breakers")).toEqual([1]);
  expect(found("ance")).toEqual([]);
});

test("the clubs with the most to come lead, not the ones that listed the most so far", () => {
  const clubs = [club(1, "Engineering Society", { event_count: 159 }), club(2, "Film Club", { event_count: 4 }), club(3, "Swim Team", { event_count: 9 })];
  const events = [
    event(10, "Long over", -500, { club_id: 1 }), event(11, "Called off", 3, { club_id: 1, cancelled: true }),
    event(12, "Movie Night", 2, { club_id: 2 }), event(13, "Short Films", 4, { club_id: 2 }),
    // Every club that runs an event counts it; a host the page does not list is never suggested.
    event(14, "Pool Movie", 6, { club_id: 9, cohosts: [{ id: 3, club_name: "Swim Team" }] as Event["cohosts"] }),
  ];
  expect(clubsByUpcomingEvents(clubs, events, NOW_MS).map(({ id }) => id)).toEqual([2, 3]);
});

const TORONTO = "America/Toronto";

function position(id: number, title: string, deadline_date: string | null, overrides: Partial<Position> = {}): Position {
  return {
    id, title, deadline_date, deadline_at: null, position_type: "volunteer", is_active: true, club_name: "Film Club",
    added_at: new Date(NOW_MS - 24 * HOUR_MS).toISOString(), ...overrides,
  } as Position;
}

test("closed positions are suggested only while the page lists the past ones", () => {
  const positions = [
    position(1, "Treasurer", "2026-11-20"), position(2, "Treasurer", "2026-11-01"), position(3, "Treasurer", null),
    position(4, "Designer", "2026-11-20", { club_name: "Chess Club", club_ig: "treasurehunt" }), position(5, "Treasurer", null, { is_active: false }),
  ];
  const found = (past: boolean) => suggestFor("treas", findablePositions(positions, past, TORONTO, NOW_MS), []).map(({ id }) => id);
  expect(found(false)).toEqual([1, 3, 4]);
  expect(found(true)).toEqual([2, 5]);
});

test("the positions that close first lead, and the ones without a deadline wait for a letter", () => {
  const positions = [
    position(1, "Later", "2026-11-20"), position(2, "No deadline", null), position(3, "Today", "2026-11-08"),
    position(4, "Today at noon", "2026-11-08", { deadline_at: "2026-11-08T17:00:00Z" }),
  ];
  expect(closingSoonest(positions).map(({ id }) => id)).toEqual([4, 3, 1]);
});

test("a deadline reads the same in the list as on the position's card", () => {
  const t = ((key: string, values?: { date?: string }) => [key, values?.date].filter(Boolean).join(" ")) as Parameters<typeof positionDeadlineLabel>[1]["t"];
  const label = (deadline: string | null, { inWords = true, ...overrides }: Partial<Position> & { inWords?: boolean } = {}) =>
    positionDeadlineLabel(position(1, "Treasurer", deadline, overrides), { t, locale: "en", timeZone: TORONTO, now: NOW_MS, inWords });
  expect(label("2026-11-20")).toBe("positions.due Nov 20");
  expect(label("2026-11-09")).toBe("positions.dueTomorrow");
  expect(label("2026-11-09", { inWords: false })).toBe("positions.due Nov 9");
  expect(label("2026-11-01")).toBe("positions.closedOn Nov 1");
  expect(label("2026-11-20", { is_active: false })).toBe("positions.closed");
  expect(label(null)).toBeNull();
});
