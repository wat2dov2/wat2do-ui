import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";

const require = createRequire(import.meta.url);
// The test runner's own module loader turns JSX into its component-test objects,
// so the button is rendered with the plain CommonJS React and every source file
// is transpiled here, as admin-submission-view.unit.spec.ts does.
const { createElement } = require("react");
const { renderToStaticMarkup } = require("react-dom/server");
const en: { admin: Record<string, string> } = JSON.parse(
  readFileSync(new URL("../src/features/admin/locales/en.json", import.meta.url), "utf8"),
);

function sourceFile(path: string): URL | null {
  for (const suffix of [".tsx", ".ts", "/index.tsx", "/index.ts"]) {
    const url = new URL(`../src/${path}${suffix}`, import.meta.url);
    if (existsSync(url)) return url;
  }
  return null;
}

/** What the stubbed edges saw: the clubs removed and the dialog's confirm button. */
const seen: { removed: number[]; confirm?: () => Promise<void>; dialogOpen?: boolean } = { removed: [] };

/** The admin's English strings, as react-i18next would render them. */
const t = (key: string) => {
  const [namespace, name] = key.split(".");
  return namespace === "admin" ? en.admin[name] ?? key : key;
};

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
      // The API call is the network edge: record which club the confirmation removes.
      if (id === "@/features/admin/api/admin.api") return {
        adminRemoveClub: async (clubId: number) => { seen.removed.push(clubId); },
      };
      if (id === "@/shared/hooks/use-toast") return { toast: () => {} };
      // The dialog portals its content only in a browser: render its parts in place.
      if (id === "@/shared/ui/dialog") {
        const part = (slot: string) => ({ children }: { children?: unknown }) => createElement("div", { "data-slot": slot }, children);
        return {
          Dialog: ({ open, children }: { open: boolean; children?: unknown }) => {
            seen.dialogOpen = open;
            return createElement("div", { "data-slot": "dialog" }, children);
          },
          DialogContent: part("dialog-content"), DialogHeader: part("dialog-header"),
          DialogTitle: part("dialog-title"), DialogDescription: part("dialog-description"), DialogFooter: part("dialog-footer"),
        };
      }
      if (id === "@/shared/ui/loading-button") return {
        LoadingButton: ({ onClick, children }: { onClick: () => Promise<void>; children?: unknown }) => {
          seen.confirm = onClick;
          return createElement("button", { "data-slot": "confirm" }, children);
        },
      };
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

test("an admin's Remove (added by mistake) says what it does, then removes that club once confirmed", async () => {
  const { RemoveClubButton } = load("features/admin/components/shared/RemoveClubButton") as {
    RemoveClubButton: (props: { clubId: number }) => unknown;
  };
  const markup: string = renderToStaticMarkup(createElement(RemoveClubButton, { clubId: 30514 }));

  // The button, never the word "reject" (Chewtle, 2026-12-02).
  expect(markup).toContain(">Remove (added by mistake)</button>");
  expect(markup.toLowerCase()).not.toContain("reject");
  // Its confirmation stays closed until the button is pressed, and says what removing does.
  expect(seen.dialogOpen).toBe(false);
  expect(markup).toContain(`<div data-slot="dialog-title">${en.admin.removeClubTitle}</div>`);
  const description = en.admin.removeClubConfirm.replace(/'/g, "&#x27;");
  expect(markup).toContain(`<div data-slot="dialog-description">${description}</div>`);
  expect(en.admin.removeClubConfirm).toContain("unfollowed and never followed again");
  expect(en.admin.removeClubConfirm).toContain("all its events come off the site");
  expect(markup).toContain(`<button data-slot="confirm">${en.admin.removeClubAction}</button>`);

  // Confirming removes exactly this club.
  await seen.confirm!();
  expect(seen.removed).toEqual([30514]);
});
