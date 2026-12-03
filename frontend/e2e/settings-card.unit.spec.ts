import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
// The test runner's own module loader turns JSX into its component-test objects,
// so the tabs render with the plain CommonJS React and every source file is
// transpiled here, as admin-submission-view.unit.spec.ts does.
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
      if (id === "@/shared/lib/i18n") return { default: { t: (key: string) => key, language: "en" }, getStoredLanguage: () => "en" };
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) };
      if (id === "next/navigation") return { useRouter: () => ({ replace() {}, push() {} }) };
      if (id === "@/shared/hooks/useSchoolDirectory") return {
        useSchoolDirectory: () => ({ schools: [], getSchoolName: (slug: string) => slug, schoolBySlug: new Map([["uwaterloo", { faculties: ["Math"] }]]) }),
      };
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

function render(path: string, name: string, props: object): string {
  const component = (load(path) as Record<string, (props: object) => unknown>)[name];
  const client = new QueryClient();
  return renderToStaticMarkup(createElement(QueryClientProvider, { client }, createElement(component, props)));
}

/** No divider of any kind between a settings card's fields (Tony, 2026-12-03). */
function expectNoDividers(markup: string) {
  expect(markup).not.toContain('data-slot="separator"');
  expect(markup).not.toContain('role="separator"');
  expect(markup).not.toMatch(/divide-[xy]|border-[tb]\b/);
}

test("the profile settings card sets its fields apart by space, with no dividers", () => {
  const markup = render("features/settings/components/ProfileTab", "ProfileTab", {
    profile: { school: "uwaterloo", faculty: "Math", isFirstYear: false, interests: [] },
    isLoading: false,
    disabled: false,
    onProfileChange() {},
  });
  for (const label of ["settings.profile.school", "settings.profile.faculty", "settings.profile.firstYearStudent", "settings.profile.interests"]) {
    expect(markup).toContain(label);
  }
  expectNoDividers(markup);
  expect(markup).toMatch(/data-slot="card-content" class="[^"]*flex flex-col gap-6/);
});

test("the notification settings card has no dividers between its switches", () => {
  const markup = render("features/settings/components/NotificationsTab", "NotificationsTab", {
    preferences: { morningEmail: true, eventReminder: false, eventChange: true },
    isLoading: false,
    isError: false,
    disabled: false,
    onPreferenceChange() {},
    onRetry() {},
  });
  expect(markup).toContain("settings.notifications.eventChange");
  expectNoDividers(markup);
  expect(markup).toMatch(/data-slot="card-content" class="[^"]*flex flex-col gap-6/);
});
