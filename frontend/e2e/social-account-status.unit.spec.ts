import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { SocialAccount } from "../src/features/admin/lib/socialAccounts";

const require = createRequire(import.meta.url);
// Rendered with the plain CommonJS React and every source file transpiled here, as
// admin-submission-view.unit.spec.ts does, so the real account card is what is checked.
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const english = JSON.parse(readFileSync(new URL("../src/features/admin/locales/en.json", import.meta.url), "utf8"));

/** The admin's English copy, with its placeholders filled. */
function translate(key: string, values: Record<string, unknown> = {}): string {
  const found = key.split(".").reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], english);
  return typeof found === "string" ? found.replace(/{{(\w+)}}/g, (_, name: string) => String(values[name] ?? "")) : key;
}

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
      // The drawer portals its content only in a browser: render its parts in place.
      if (id === "@/shared/ui/drawer") {
        const part = (slot: string) => ({ children }: { children?: unknown }) => createElement("div", { "data-slot": slot }, children);
        return {
          Drawer: part("drawer"), DrawerContent: part("drawer-content"), DrawerHeader: part("drawer-header"),
          DrawerTitle: part("drawer-title"), DrawerDescription: part("drawer-description"), DrawerFooter: part("drawer-footer"),
        };
      }
      if (id === "@/shared/lib/i18n") return { default: { t: (key: string) => key, language: "en" }, getStoredLanguage: () => "en" };
      // Production serves images unoptimized (next.config.ts), so any poster host renders.
      if (id === "next/image") return { __esModule: true, default: (props: { src: string; alt: string; className?: string }) =>
        createElement("img", { src: props.src, alt: props.alt, className: props.className }) };
      if (id === "next/navigation") return { useRouter: () => ({ replace() {}, push() {} }) };
      if (id === "react-i18next") return { useTranslation: () => ({ t: translate, i18n: { language: "en" } }) };
      if (id === "@/shared/hooks/useSchoolDirectory") return {
        useSchoolDirectory: () => ({ getSchoolName: (slug: string) => `School ${slug}` }),
      };
      if (id.startsWith("@/") && sourceFile(id.slice(2))) return load(id.slice(2));
      if (id.startsWith(".")) {
        const relative = new URL(id, filename).pathname.split("/src/")[1];
        if (relative && sourceFile(relative)) return load(relative);
      }
      return requireNear(id);
    },
  };
  // The page's window is the test's: unset while modules load, the admin's site while the sheet renders.
  Object.defineProperty(context, "window", { get: () => (globalThis as { window?: unknown }).window });
  runInNewContext(outputText, context);
  return module.exports;
}
const { SocialAccountRow }: typeof import("../src/features/admin/components/social/SocialAccountRow") =
  load("features/admin/components/social/SocialAccountRow") as never;

const READ_AT = Date.parse("2026-12-03T15:00:00Z");

function account(overrides: Partial<SocialAccount>): SocialAccount {
  return {
    account_key: "tmu",
    username: "wat2do.tmu",
    followers_count: 1200,
    requires_reauthorization: false,
    token_expires_at: "2027-01-27T00:00:00Z",
    // Recent enough that the card shows no quiet-notifications badge.
    last_notification_at: new Date(Date.now() - 3_600_000).toISOString(),
    followers_history: [],
    posts: [],
    ...overrides,
  };
}

function card(overrides: Partial<SocialAccount>): string {
  return renderToStaticMarkup(createElement(SocialAccountRow, { account: account(overrides), readAt: READ_AT }));
}

const recently = () => new Date(Date.now() - 2 * 3_600_000).toISOString();

test("a restricted account's card names the areas Instagram warns about", () => {
  const html = card({
    account_status: {
      checked_at: recently(),
      status: "restricted",
      headline: "Some features are limited",
      summary: "",
      items: [
        { name: "Features", state: "warning" },
        { name: "Content and message removals", state: "ok" },
      ],
    },
  });
  expect(html).toContain("Restricted: Features");
  expect(html).not.toContain("Content and message removals");
  expect(html).toContain('title="Some features are limited"');
});

test("a clear account's card says so with when it was read, and an unread one says it was never read", () => {
  const clear = card({
    account_status: { checked_at: recently(), status: "clear", headline: "", summary: "", items: [{ name: "Features", state: "ok" }] },
  });
  expect(clear).toMatch(/Account Status clear \S/);
  expect(card({})).toContain("Account Status not read yet");
});
