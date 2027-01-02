import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { filterClubs, normalizeClub, sortClubsByEvents, sortClubsByPositions, resolveClubByInstagramHandle, suggestClubsByHandle } from "../src/features/clubs/api/clubService";
import { normalizeInstagramHandle } from "../src/shared/utils/url";
import type { ApiClubResponse } from "../src/shared/generated";
import { dateTimeFormat } from "../src/shared/utils/dateTimeFormat";

const clubs = [
  { id: 1, club_name: "Tech Club", categories: ["Technology"], event_count: 2 },
  { id: 2, club_name: "Board Games", categories: ["Social"], event_count: 1 },
  { id: 3, club_name: "Tech Society", categories: ["Technology", "Social"], event_count: 0 },
].map(club => normalizeClub({ ...club, club_type: "independent", school: "uwaterloo" } as ApiClubResponse));

test("combines cached search, OR categories, minimum count and membership without mutation", () => {
  const filters = { search: " TECH ", categories: ["Social", "Technology"], minEvents: 1 };
  expect(filterClubs(clubs, filters).map(club => club.id)).toEqual([1]);
  expect(filterClubs(clubs, { ...filters, ids: [] })).toEqual([]);
  expect(filterClubs(clubs, { ...filters, minEvents: 0, ids: [3] }).map(club => club.id)).toEqual([3]);
  expect(filterClubs(clubs, { search: "", categories: [], minEvents: 0 })).toEqual(clubs);
  expect(clubs.map(club => club.id)).toEqual([1, 2, 3]);
});

test("lists the clubs with the most events first, then by name, without mutation", () => {
  const more = [...clubs, normalizeClub({ id: 4, club_name: "Archery", categories: [], event_count: 2, club_type: "independent", school: "uwaterloo" } as ApiClubResponse)];
  expect(sortClubsByEvents(more).map(club => club.id)).toEqual([4, 1, 2, 3]);
  expect(more.map(club => club.id)).toEqual([1, 2, 3, 4]);
});

test("lists the clubs with enough open positions, the most first and equal ones in the usual order", () => {
  const hiring = [[1, 3], [2, 12], [3, 3], [4, 1]].map(([id, position_count]) =>
    normalizeClub({ id, club_name: `Club ${id}`, categories: [], event_count: id, position_count, club_type: "independent", school: "uwaterloo" } as unknown as ApiClubResponse));
  const ids = (minPositions: number | null) =>
    sortClubsByPositions(filterClubs(hiring, { search: "", categories: [], minEvents: 0, minPositions })).map(club => club.id);
  expect(ids(null)).toEqual([2, 3, 1, 4]);
  expect(ids(3)).toEqual([2, 3, 1]);
  expect(ids(10)).toEqual([2]);
  expect(filterClubs(clubs, { search: "", categories: [], minEvents: 0, minPositions: 1 })).toEqual([]);
  expect(hiring.map(club => club.id)).toEqual([1, 2, 3, 4]);
});

test("search also finds a club by its Instagram handle, with or without the @", () => {
  const withHandle = [
    normalizeClub({ id: 7, club_name: "University of Alberta Palaeontological Society", ig: "uofaps", categories: [], event_count: 6, club_type: "independent", school: "ualberta" } as ApiClubResponse),
    ...clubs,
  ];
  const ids = (search: string) => filterClubs(withHandle, { search, categories: [], minEvents: 0 }).map(club => club.id);
  expect(ids("uofaps")).toEqual([7]);
  expect(ids("@UofAPS")).toEqual([7]);
  expect(ids("palaeo")).toEqual([7]);
  expect(ids("@")).toEqual([]);
});

test("switching managed clubs hides old rows immediately and ignores late roster responses", async () => {
  let clubId = 1;
  const state: unknown[] = [];
  let stateIndex = 0;
  let effect: (() => void | (() => void)) | undefined;
  const pending = new Map<number, (members: unknown[]) => void>();
  const t = (key: string) => key;
  const filename = new URL("../src/features/club-panel/pages/ClubPanelMembersPage.tsx", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const pageModule = { exports: {} as typeof import("../src/features/club-panel/pages/ClubPanelMembersPage") };
  runInNewContext(outputText, {
    exports: pageModule.exports,
    require: (id: string) => {
      if (id === "react") return {
        useState: (initial: unknown) => {
          const index = stateIndex++;
          if (!(index in state)) state[index] = initial;
          return [state[index], (next: unknown) => {
            state[index] = typeof next === "function" ? next(state[index]) : next;
          }];
        },
        useEffect: (callback: () => void | (() => void)) => { effect = callback; },
        useCallback: (callback: unknown) => callback,
      };
      if (id === "react/jsx-runtime") return {
        jsx: (_type: unknown, props: unknown) => props,
        jsxs: (_type: unknown, props: unknown) => props,
      };
      if (id === "react-i18next") return { useTranslation: () => ({ t, i18n: { language: "en" } }) };
      if (id === "@/features/auth") return { useAuthState: () => ({ clubId }) };
      if (id === "next/navigation") return { useRouter: () => ({ push: () => undefined }) };
      if (id === "@/shared/constants/routes") return { ROUTES: { CLUB_PANEL_MEMBERS: "/club-panel/members" } };
      if (id === "@/features/clubs") return { useActiveClub: () => ({ clubId, club: { school: "uwaterloo" } }) };
      if (id === "@/shared/hooks/useSchoolDirectory") return { useSchoolDirectory: () => ({ getSchoolTimezone: () => "America/Toronto" }) };
      if (id === "@/shared/utils/dateTimeFormat") return { dateTimeFormat };
      if (id === "../api/members.api") return {
        fetchClubMembers: (requestedClubId: number) => new Promise((resolve) => pending.set(requestedClubId, resolve)),
        fetchClubInvitations: async () => [],
      };
      return {};
    },
  });
  const render = () => {
    stateIndex = 0;
    return JSON.stringify(pageModule.exports.ClubPanelMembersPage());
  };
  const members = (id: number) => [{ user_id: String(id), email: `manager-${id}@example.test`, full_name: `Manager ${id}`, role: "owner", joined_at: "2026-01-01" }];
  const settle = () => new Promise<void>((resolve) => setImmediate(resolve));

  render();
  let cleanup = effect?.();
  pending.get(1)?.(members(1));
  await settle();
  expect(render()).toContain("manager-1@example.test");

  clubId = 2;
  expect(render()).not.toContain("manager-1@example.test");
  if (cleanup) cleanup();
  cleanup = effect?.();
  clubId = 3;
  expect(render()).not.toContain("manager-1@example.test");
  if (cleanup) cleanup();
  cleanup = effect?.();

  pending.get(2)?.(members(2));
  await settle();
  const awaitingCurrentClub = render();
  expect(awaitingCurrentClub).not.toContain("manager-2@example.test");
  expect(awaitingCurrentClub).toContain('"aria-busy":"true"');
  pending.get(3)?.(members(3));
  await settle();
  expect(render()).toContain("manager-3@example.test");
  if (cleanup) cleanup();
});


test("organization input resolves only unambiguous Instagram identities, not display names", () => {
  const directory = [
    { ...clubs[0], club_name: "Same club name", ig: "@UW.Tech" },
    { ...clubs[1], club_name: "Same club name", ig: "https://www.instagram.com/board_games/?hl=en" },
  ];
  for (const handle of ["uw.tech", "@UW.TECH", "@@uw.tech", " https://instagram.com/uw.tech/?hl=en "]) {
    expect(resolveClubByInstagramHandle(directory, handle)?.id).toBe(1);
  }
  expect(resolveClubByInstagramHandle(directory, "@board_games")?.id).toBe(2);
  for (const value of ["", "Same club name", "missing", "https://example.com/uw.tech", "https://instagram.com/p/123/", "uw.tech/extra"]) {
    expect(resolveClubByInstagramHandle(directory, value)).toBeUndefined();
  }
  expect(resolveClubByInstagramHandle([...directory, { ...clubs[2], ig: "uw.tech" }], "@uw.tech")).toBeUndefined();
});

test("Instagram identity parsing keeps profile handles and rejects non-profile URLs", () => {
  expect(normalizeInstagramHandle("https://www.instagram.com/UW.Tech/?hl=en")).toBe("UW.Tech");
  expect(normalizeInstagramHandle("instagram.com/uw.tech/")).toBe("uw.tech");
  expect(normalizeInstagramHandle(" @uw.tech ")).toBe("uw.tech");
  expect(normalizeInstagramHandle("@@uw.tech")).toBe("uw.tech");
  for (const input of [null, undefined, "https://instagram.com/", "https://instagram.com/reels/", "https://instagram.com/user/post", "javascript:alert(1)", "https://instagram.com.evil.test/user"]) {
    expect(normalizeInstagramHandle(input)).toBe("");
  }
});


test("organization field submits canonical IDs while displaying the typed handle", () => {
  const directory = [{ ...clubs[0], ig: "uw.tech" }, { ...clubs[1], ig: "board_games" }];
  let value: number | null = null;
  let draft: unknown;
  const filename = new URL("../src/features/clubs/components/ClubInput.tsx", import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const component = { exports: {} as typeof import("../src/features/clubs/components/ClubInput") };
  runInNewContext(outputText, {
    exports: component.exports,
    require: (id: string) => {
      if (id === "react") return {
        useState: (initial: unknown) => {
          draft ??= initial;
          return [draft, (next: unknown) => { draft = next; }];
        },
        useDeferredValue: (next: unknown) => next,
        useMemo: (compute: () => unknown) => compute(),
      };
      if (id === "react/jsx-runtime") return { jsx: (_type: unknown, props: unknown) => props, jsxs: (_type: unknown, props: unknown) => props };
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key }) };
      if (id.endsWith("/clubService")) return { resolveClubByInstagramHandle, suggestClubsByHandle };
      if (id.endsWith("/string")) return { nameInitial: (name: string) => name[0] };
      if (id.endsWith("/clubCardContent")) return { getClubSocialHandle: (club: { ig: string }) => `@${normalizeInstagramHandle(club.ig)}` };
      return {};
    },
  });
  const render = (availableClubs = directory) => component.exports.ClubInput({
    value, clubs: availableClubs, onChange: next => { value = next; }, touched: true,
  }) as unknown as {
    label: string; value: string; disabled: boolean; error?: string; onChange: (text: string) => void;
    suggestions: { items: { key: number }[]; onSelect: (key: number) => void };
  };
  expect(render([]).disabled).toBe(true);
  expect(render().disabled).toBe(false);
  expect(render().label).toBe("forms.instagramHandle");
  render().onChange("@UW.Tech");
  expect(value).toBe(1);
  expect(render().value).toBe("@UW.Tech");
  render().onChange("Tech Club");
  expect(value).toBeNull();
  expect(render().error).toBe("clubs.noClubsFound");
  render().onChange("https://instagram.com/board_games/");
  expect(value).toBe(2);
  render().onChange("");
  expect(value).toBeNull();
  expect(render().value).toBe("");
  value = 1;
  expect(render().value).toBe("@uw.tech");

  // Typing part of a handle or name offers the matching clubs; picking one fills in its handle.
  render().onChange("board");
  expect(value).toBeNull();
  expect(render().suggestions.items.map(item => item.key)).toEqual([2]);
  render().suggestions.onSelect(2);
  expect(value).toBe(2);
  expect(render().value).toBe("@board_games");

  // A club owner's own club is shown and cannot be changed or reported as unknown.
  const locked = (club: typeof directory[number]) => component.exports.ClubInput({
    value: club.id, clubs: [club], locked: true, onChange: () => undefined, touched: true,
  }) as unknown as { value: string; disabled: boolean; error?: string; suggestions: { items: unknown[] } };
  draft = { handle: "typed", resolvedId: null };
  expect(locked(directory[1])).toMatchObject({ value: "@board_games", disabled: true, error: undefined });
  expect(locked(directory[1]).suggestions.items).toEqual([]);
});


test("handle suggestions rank handle starts, then name words, then matches anywhere", () => {
  const directory = [
    { ...clubs[0], id: 11, club_name: "Waterloo Robotics", ig: "uwrobotics" },
    { ...clubs[0], id: 12, club_name: "Robot Fighting League", ig: "fightbots" },
    { ...clubs[0], id: 13, club_name: "Hardware Club", ig: "uwhw.robo" },
    { ...clubs[0], id: 14, club_name: "Robotics Without A Handle", ig: null },
    { ...clubs[0], id: 15, club_name: "Chess", ig: "robo.chess" },
  ];
  const ids = (typed: string) => suggestClubsByHandle(directory, typed, 8).map(club => club.id);
  expect(ids("robo")).toEqual([15, 12, 11, 13]);
  expect(ids("@UWRO")).toEqual([11]);
  expect(ids("https://www.instagram.com/fightbots/")).toEqual([12]);
  expect(ids("  ")).toEqual([]);
  expect(suggestClubsByHandle(directory, "robo", 2).map(club => club.id)).toEqual([15, 12]);
});

test("New clubs uses creation dates from the cached directory and composes with other filters", () => {
  const cutoff = "2026-10-01T12:00:00Z";
  const directory = [
    { ...clubs[0], created_at: cutoff },
    { ...clubs[1], created_at: "2026-10-01T11:59:59Z" },
    { ...clubs[2], created_at: "2026-10-02T11:00:00Z" },
    { ...clubs[0], id: 4, created_at: null },
    { ...clubs[0], id: 5, created_at: "invalid" },
  ];
  const filters = { search: "", categories: [], minEvents: 0, addedSince: cutoff };
  expect(filterClubs(directory, filters).map(club => club.id)).toEqual([1, 3]);
  expect(filterClubs(directory, { ...filters, search: "tech", minEvents: 1, ids: [1, 2] }).map(club => club.id)).toEqual([1]);
  expect(filterClubs(directory, { ...filters, addedSince: null })).toEqual(directory);
  expect(normalizeClub({ ...clubs[0], created_at: cutoff } as ApiClubResponse).created_at).toBe(cutoff);
});
