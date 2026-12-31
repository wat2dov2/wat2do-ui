import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
// The club page is rendered with the plain CommonJS React and every source file
// transpiled here, as admin-submission-view.unit.spec.ts does; only the
// browser-bound and signed-in edges are stubbed.
const { QueryClient, QueryClientProvider } = require("@tanstack/react-query");
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");

function sourceFile(path: string): URL | null {
  for (const suffix of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
    const url = new URL(`../src/${path}${suffix}`, import.meta.url);
    if (existsSync(url)) return url;
  }
  return null;
}
const loaded = new Map<string, object>();
const noop = () => {};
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
      if (id === "@/shared/lib/i18n") return { __esModule: true, default: { t: (key: string) => key, language: "en", addResourceBundle: noop }, getStoredLanguage: () => "en" };
      if (id === "next/image") return { __esModule: true, default: (props: { src: string; alt: string; className?: string }) =>
        createElement("img", { src: props.src, alt: props.alt, className: props.className }) };
      if (id === "next/navigation") return {
        useRouter: () => ({ replace: noop, push: noop }), usePathname: () => "/clubs/1",
        useSearchParams: () => new URLSearchParams(),
      };
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => ({
        "clubs.allClubs": "All clubs", "clubs.follow": "Follow", "clubs.claimClub": "Claim club",
        "navigation.events": "Events", "navigation.positions": "Positions",
      } as Record<string, string>)[key] ?? key, i18n: { language: "en" } }), withTranslation: () => (C: unknown) => C, Trans: () => null, initReactI18next: {} };
      if (id === "@/features/auth/hooks/useAuthState") return { useAuthState: () => ({ clubs: [] }) };
      if (id === "@/features/auth/hooks/useSignupPrompt") return { useAccountAction: () => (fn: () => void) => fn() };
      if (id === "@/features/clubs/hooks/useOpenClubPanel") return { useOpenClubPanel: () => noop };
      if (id === "@/features/clubs/components/ClaimClubModal") return { ClaimClubModal: () => null };
      if (id === "@/features/clubs/store/savedClubs.store") return { useSavedClubsStore: (select: (s: object) => unknown) =>
        select({ toggleSaveClub: noop, savedClubIds: [] }) };
      if (id === "@/shared/hooks/usePageBack") return { usePageBack: (fallback: object) => fallback };
      if (id === "@/features/events/components/ClubEventsGrid") return { ClubEventsGrid: () => null };
      if (id === "@/features/positions/components/ClubPositionsGrid") return { ClubPositionsGrid: () => null };
      if (id === "@/shared/hooks/useSchoolDirectory") return { useSchoolDirectory: () => ({ getSchoolName: () => "UTSC", schoolBySlug: new Map() }) };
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

const CLUB = {
  id: 1, club_name: "Korean Organization of Students (KOS)", status: "approved", categories: ["Cultural"],
  club_page: "https://sop.utoronto.ca/group/korean-organization-of-students-kos-utsc/",
  ig: "kos.utsc_official_account", discord: "https://discord.gg/abcdefg", club_type: "club", school: "utsc",
  logo_url: "", verified: true,
};

function renderClubPage() {
  const { ClubDetailsPage } = load("features/clubs/pages/ClubDetailsPage") as { ClubDetailsPage: (p: object) => unknown };
  const { TooltipProvider } = load("shared/ui/tooltip") as { TooltipProvider: (p: object) => unknown };
  return renderToStaticMarkup(createElement(QueryClientProvider, { client: new QueryClient() },
    createElement(TooltipProvider, null, createElement(ClubDetailsPage, {
      clubId: CLUB.id, initialClub: CLUB, schoolName: "University of Toronto Scarborough", events: null, positions: null,
    }))));
}

test("a club's website, Instagram and Discord links stay on one line and end in an ellipsis", () => {
  const html = renderClubPage();
  const links = [...html.matchAll(/<a data-slot="icon-link"[^>]*class="([^"]*)"[^>]*>(.*?)<\/a>/g)];
  expect(links).toHaveLength(3);
  for (const [, className, inner] of links) {
    // The link may shrink to its row, and its label truncates inside it.
    expect(className.split(" ")).toEqual(expect.arrayContaining(["flex", "min-w-0", "max-w-full"]));
    expect(inner).toMatch(/<span dir="auto" class="min-w-0 truncate">[^<]+<\/span>$/);
  }
  expect(links[0][2]).toContain(CLUB.club_page);
  expect(links[1][2]).toContain(`@${CLUB.ig}`);
});

test("the club's name breaks inside the page and wrapped heading lines keep clear of each other", () => {
  const html = renderClubPage();
  expect(html).toMatch(/<h1 data-slot="page-header-title"[^>]*class="[^"]*wrap-anywhere/);
  // On a phone the logo row holds two lines whatever the name, as the loading skeleton's does.
  expect(html).toMatch(/<span data-slot="club-header-title" class="[^"]*max-sm:min-h-\[2lh\]/);
  const css = readFileSync(new URL("../src/index.css", import.meta.url), "utf8");
  for (const size of ["2xl", "3xl"]) {
    const lineHeight = Number(css.match(new RegExp(`--text-${size}--line-height: ([\\d.]+);`))?.[1]);
    expect(lineHeight).toBeGreaterThanOrEqual(1.15);
  }
});
