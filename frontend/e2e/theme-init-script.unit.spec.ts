import { expect, test } from "@playwright/test";
import { readdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";

const require = createRequire(import.meta.url);
const { BROWSER_BAR_COLORS, themeInitScript }: typeof import("../src/shared/lib/themeInitScript") =
  require("../src/shared/lib/themeInitScript");

const SOURCE = new URL("../src/", import.meta.url);
const COOKIE = (theme: string) => `wat2do_cookie_choice=accepted; ${STORAGE_KEYS.THEME}=${theme}`;
const blocked = () => { throw new Error("The browser blocks storage"); };

/** Runs the head script on the server's page, in a browser on a light device that kept `cookie`, `stored` and, from an old visit, `storedByVisit`. */
function openPage({ cookie = "", stored = () => null, storedByVisit = null }: { cookie?: string | (() => string); stored?: () => string | null; storedByVisit?: string | null }) {
  const classes = new Set(["dark", "no-transitions"]);
  const head: { name?: string; content?: string }[] = [];
  const frames: (() => void)[] = [];
  const document = {
    get cookie() { return typeof cookie === "string" ? cookie : cookie(); },
    documentElement: { classList: { remove: (name: string) => classes.delete(name) } },
    createElement: () => ({}),
    head: { appendChild: (element: object) => head.push(element) },
  };
  const localStorage = { getItem: (key: string) => (key === STORAGE_KEYS.THEME_CHOICE ? stored() : key === STORAGE_KEYS.THEME ? storedByVisit : null) };
  const window = { matchMedia: (query: string) => ({ matches: query.includes("light") }) };
  new Function("document", "localStorage", "window", "requestAnimationFrame", themeInitScript)(
    document, localStorage, window, (frame: () => void) => frames.push(frame),
  );
  const theme = classes.has("dark") ? "dark" : "light";
  // The browser's bar always matches the page, from the one tag the script writes.
  expect(head).toEqual([{ name: "theme-color", content: BROWSER_BAR_COLORS[theme] }]);
  expect(classes.has("no-transitions")).toBe(true);
  while (frames.length) frames.shift()!();
  expect(classes.has("no-transitions")).toBe(false);
  return theme;
}

test("a visitor who never chose a theme gets dark, on a light device too", () => {
  expect(openPage({})).toBe("dark");
});

test("the device's light setting an old visit stored is not a choice", () => {
  expect(openPage({ storedByVisit: JSON.stringify("light") })).toBe("dark");
  expect(openPage({ storedByVisit: JSON.stringify("dark"), cookie: COOKIE("light") })).toBe("light");
});

test("a saved choice wins, from the cookie or from this site's storage", () => {
  for (const theme of ["light", "dark"]) {
    expect(openPage({ cookie: COOKIE(theme) })).toBe(theme);
    expect(openPage({ stored: () => JSON.stringify(theme) })).toBe(theme);
    expect(openPage({ stored: () => theme })).toBe(theme);
  }
  // The cookie follows a visitor across schools, so it is the newer of the two.
  expect(openPage({ cookie: COOKIE("light"), stored: () => JSON.stringify("dark") })).toBe("light");
  expect(openPage({ cookie: COOKIE("dark"), stored: () => JSON.stringify("light") })).toBe("dark");
});

test("a browser that blocks storage gets dark, unless its cookie says light", () => {
  expect(openPage({ stored: blocked })).toBe("dark");
  expect(openPage({ cookie: blocked, stored: blocked })).toBe("dark");
  expect(openPage({ cookie: COOKIE("light"), stored: blocked })).toBe("light");
});

test("the server's page is dark, and the script runs in its head, before anything is painted", () => {
  const layout = readFileSync(new URL("app/layout.tsx", SOURCE), "utf8");
  expect(layout).toMatch(/<html[^>]*className=\{`dark /);
  expect(layout).toMatch(/<head>\s*<script\s+id="theme-init"/);
});

test("nothing on the site asks for the device's light or dark setting", () => {
  const asking = readdirSync(SOURCE, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(tsx?|css)$/.test(path))
    .filter((path) => readFileSync(new URL(path, SOURCE), "utf8").includes("prefers-color-scheme"));
  expect(asking).toEqual([]);
});
