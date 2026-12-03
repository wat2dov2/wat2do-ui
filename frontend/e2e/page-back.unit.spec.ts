import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { profileOrigin, type PageBack } from "../src/shared/hooks/usePageBack";
import { usePageVisitsStore } from "../src/shared/store/pageVisits.store";

const { ROUTES }: typeof import("../src/shared/constants/routes") =
  createRequire(import.meta.url)("../src/shared/constants/routes");

const ALL_EVENTS: PageBack = { href: "/events", label: "events.allEvents" };
const ALL_CLUBS: PageBack = { href: "/clubs", label: "clubs.allClubs" };

/** Opens each page in turn, as AppNavigation records them, from a fresh tab. */
function openPages(...locations: string[]) {
  usePageVisitsStore.setState({ current: null, previous: null });
  for (const location of locations) usePageVisitsStore.getState().visit(location);
  return usePageVisitsStore.getState().previous;
}

/** usePageBack with its translation stubbed to the key and its store read as the component would. */
function loadUsePageBack(): (fallback: PageBack) => PageBack {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL("../src/shared/hooks/usePageBack.ts", import.meta.url), "utf8"),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  );
  const hookModule = { exports: {} as { usePageBack: (fallback: PageBack) => PageBack } };
  runInNewContext(outputText, {
    exports: hookModule.exports,
    URL,
    require: (id: string) => {
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key }) };
      if (id === "@/shared/constants/routes") return { ROUTES };
      if (id === "@/shared/store/pageVisits.store") {
        return {
          usePageVisitsStore: <T>(select: (state: ReturnType<typeof usePageVisitsStore.getState>) => T) =>
            select(usePageVisitsStore.getState()),
        };
      }
      throw new Error(`unexpected import ${id}`);
    },
  });
  return hookModule.exports.usePageBack;
}

test("an event opened from the profile goes back to the profile", () => {
  openPages("/events", "/profile", "/events/42");
  expect(loadUsePageBack()(ALL_EVENTS)).toEqual({ href: "/profile", label: "profile.backToProfile" });
});

test("a club opened from a profile tab goes back to that tab", () => {
  openPages("/profile", "/profile?tab=clubs", "/clubs/7");
  expect(loadUsePageBack()(ALL_CLUBS)).toEqual({ href: "/profile?tab=clubs", label: "profile.backToProfile" });
});

test("a submitted position opened from the profile (its club's Positions tab) goes back to the Positions tab", () => {
  openPages("/profile?tab=positions", "/clubs/7?tab=positions");
  expect(loadUsePageBack()(ALL_CLUBS)).toEqual({ href: "/profile?tab=positions", label: "profile.backToProfile" });
});

test("a page opened from anywhere else keeps its own list", () => {
  openPages("/profile", "/events", "/events/42");
  expect(loadUsePageBack()(ALL_EVENTS)).toEqual(ALL_EVENTS);
  openPages("/profile", "/clubs/7", "/events/42");
  expect(loadUsePageBack()(ALL_EVENTS)).toEqual(ALL_EVENTS);
});

test("a page opened directly (a shared link, a new tab, a reload) keeps its own list", () => {
  openPages("/events/42");
  expect(loadUsePageBack()(ALL_EVENTS)).toEqual(ALL_EVENTS);
});

test("recording the page already open keeps where the visitor came from", () => {
  expect(openPages("/profile?tab=clubs", "/clubs/7", "/clubs/7")).toBe("/profile?tab=clubs");
});

test("only the profile page itself counts as the profile", () => {
  expect(profileOrigin("/profile?tab=events")).toBe("/profile?tab=events");
  expect(profileOrigin("/profile")).toBe("/profile");
  expect(profileOrigin("/profiles")).toBeNull();
  expect(profileOrigin("/club-panel?tab=profile")).toBeNull();
  expect(profileOrigin(null)).toBeNull();
});
