import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { Club } from "../src/shared/types";

const require = createRequire(import.meta.url);
// The test runner's own module loader turns JSX into its component-test objects,
// so the button is rendered with the plain CommonJS React and every source file
// is transpiled here, as remove-club-button.unit.spec.ts does.
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

function sourceFile(path: string): URL | null {
  for (const suffix of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
    const url = new URL(`../src/${path}${suffix}`, import.meta.url);
    if (existsSync(url)) return url;
  }
  return null;
}

/** The labels by key, so the test reads which string each state shows. */
const t = (key: string) => key;

const loaded = new Map<string, object>();

/** A source module with its imports loaded the same way; only the browser-bound edges are stubbed. */
function load(path: string): object {
  const cached = loaded.get(path);
  if (cached) return cached;
  const filename = sourceFile(path)!;
  const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX, esModuleInterop: true },
  });
  const module = { exports: {} };
  loaded.set(path, module.exports);
  const requireNear = createRequire(filename);
  const context = {
    exports: module.exports, module, process, console, URL, URLSearchParams, setTimeout, clearTimeout, Intl,
    require: (id: string) => {
      if (id.endsWith(".css")) return {};
      if (id === "@/features/clubs/store/savedClubs.store") return {
        useSavedClubsStore: (select: (state: { toggleSaveClub: () => void; hasLoaded: boolean }) => unknown) => select({ toggleSaveClub() {}, hasLoaded: true }),
      };
      if (id === "@/features/clubs/hooks/useOpenClubPanel") return { useOpenClubPanel: () => () => {} };
      if (id === "@/features/auth/hooks/useSignupPrompt") return { useAccountAction: () => (action: () => void) => action() };
      if (id === "react-i18next") return { useTranslation: () => ({ t, i18n: { language: "en" } }) };
      if (id.startsWith("@/") && sourceFile(id.slice(2))) return load(id.slice(2));
      if (id.startsWith(".")) {
        const relative = new URL(id, filename).pathname.split("/src/")[1];
        if (relative && sourceFile(relative)) return load(relative);
      }
      return requireNear(id);
    },
  };
  Object.defineProperty(context, "window", { get: () => (globalThis as { window?: unknown }).window });
  runInNewContext(outputText, context);
  return module.exports;
}

const CLUB = { id: 7, club_name: "Chess Club" } as Club;

type FollowButtonProps = { club: Club; isSaved: boolean; managesClub: boolean; size?: "sm" | "default" };
const { ClubFollowButton } = load("features/clubs/components/ClubFollowButton") as {
  ClubFollowButton: (props: FollowButtonProps) => unknown;
};
const render = (props: Omit<FollowButtonProps, "club">) =>
  renderToStaticMarkup(createElement(ClubFollowButton, { club: CLUB, ...props }));

test("the follow button is its label alone, in every state", () => {
  const follow = render({ isSaved: false, managesClub: false, size: "sm" });
  const following = render({ isSaved: true, managesClub: false, size: "sm" });
  const owner = render({ isSaved: false, managesClub: true, size: "sm" });

  expect(follow).toContain(">clubs.follow</span>");
  expect(following).toContain(">clubs.following</span>");
  expect(following).toContain('data-selected="true"');
  expect(owner).toContain(">clubPanel.roleOwner</span>");
  // No plus, check or selection glyph widens the button past a card's edge.
  for (const markup of [follow, following, owner]) expect(markup).not.toContain("<svg");
});

test("a label too long for its card shortens inside the button instead of spilling over", () => {
  const following = render({ isSaved: true, managesClub: false, size: "sm" });
  expect(following).toMatch(/<button[^>]*class="[^"]*\bmax-w-full\b/);
  expect(following).toContain('<span class="truncate">');
});
