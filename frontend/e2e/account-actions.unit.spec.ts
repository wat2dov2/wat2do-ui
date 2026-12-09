import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import {
  PENDING_ACCOUNT_ACTION_MS,
  accountActionTarget,
  readPendingAccountAction,
  type AccountAction,
} from "../src/features/auth/lib/accountActions";

const NOW = Date.parse("2026-12-08T22:00:00Z");
const KEY = "wat2do:pending-account-action";

/** One browser: its storage outlives every page load in it, as a tab's does across Google or a reload. */
function fakeBrowser() {
  const storage = new Map<string, string>();
  const location = { pathname: "/events", search: "?school=uwaterloo", hostname: "uwaterloo.wat2do.io" };
  const window = {
    location,
    localStorage: {
      getItem: (key: string) => storage.get(key) ?? null,
      setItem: (key: string, value: string) => void storage.set(key, value),
      removeItem: (key: string) => void storage.delete(key),
    },
  };
  const document = { cookie: "" };
  return { storage, location, window, document };
}

type Browser = ReturnType<typeof fakeBrowser>;

function sourceFile(path: string): URL | null {
  for (const suffix of [".ts", ".tsx", "/index.ts"]) {
    const url = new URL(`../src/${path}${suffix}`, import.meta.url);
    if (existsSync(url)) return url;
  }
  return null;
}

/**
 * A fresh page load in `browser`: the auth store and everything it imports
 * run again from source, so in-memory state starts empty while browser
 * storage carries over, as after a reload, Google's round trip or a new tab.
 */
function loadPage(browser: Browser) {
  const loaded = new Map<string, object>();
  const load = (path: string): object => {
    const cached = loaded.get(path);
    if (cached) return cached;
    const filename = sourceFile(path)!;
    const { outputText } = ts.transpileModule(readFileSync(filename, "utf8"), {
      compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, esModuleInterop: true, resolveJsonModule: true },
    });
    const module = { exports: {} };
    loaded.set(path, module.exports);
    const requireNear = createRequire(filename);
    runInNewContext(outputText, {
      exports: module.exports, module, console, URL, Date, JSON, Object, Number, Error,
      window: browser.window, document: browser.document,
      require: (id: string) => {
        if (id.startsWith("@/") && sourceFile(id.slice(2))) return load(id.slice(2));
        return requireNear(id);
      },
    });
    return module.exports;
  };
  return load("features/auth/store/signupPrompt.store") as typeof import("../src/features/auth/store/signupPrompt.store");
}

const save = (eventId: number) => ({ kind: "saveEvent", eventId }) as const;
const notifyMe = (eventId: number) => ({ kind: "notifyMe", eventId }) as const;

/** What a control does once the visitor is signed in and knows their state. */
function resume(page: ReturnType<typeof loadPage>, action: AccountAction, done = false, now = NOW) {
  const ran: AccountAction[] = [];
  const carried = page.resumePendingAction(action, { isDone: () => done, resume: (asked) => ran.push(asked) }, now);
  return { carried, ran };
}

test("an ask is the kind and target, whatever its details", () => {
  expect(accountActionTarget({ kind: "freeTicket", eventId: 4, dateId: "a" }))
    .toBe(accountActionTarget({ kind: "freeTicket", eventId: 4, dateId: "b" }));
  expect(accountActionTarget(save(4))).not.toBe(accountActionTarget(notifyMe(4)));
  expect(accountActionTarget(save(4))).not.toBe(accountActionTarget(save(5)));
});

test("only a well-formed, fresh ask on this site is read back", () => {
  const asked = { action: save(7), returnTo: "/events?school=uwaterloo", page: { drawer: 7 }, askedAt: NOW };
  expect(readPendingAccountAction(asked, NOW + 1000)).toEqual(asked);
  expect(readPendingAccountAction({ ...asked, page: "x" }, NOW)?.page).toEqual({});
  for (const bad of [
    null,
    "save",
    { ...asked, action: { kind: "deleteEverything", eventId: 7 } },
    { ...asked, action: { kind: "saveEvent", eventId: -1 } },
    { ...asked, action: { kind: "freeTicket", eventId: 7 } },
    { ...asked, returnTo: "//evil.example/events" },
    { ...asked, returnTo: "https://evil.example" },
    { ...asked, askedAt: "now" },
    { ...asked, askedAt: NOW + 60_000 },
  ]) {
    expect(readPendingAccountAction(bad, NOW)).toBeNull();
  }
  expect(readPendingAccountAction(asked, NOW + PENDING_ACCOUNT_ACTION_MS)).not.toBeNull();
  expect(readPendingAccountAction(asked, NOW + PENDING_ACCOUNT_ACTION_MS + 1)).toBeNull();
});

test("email code in the popup: the control carries the ask out once, never again on a refresh", () => {
  const browser = fakeBrowser();
  const page = loadPage(browser);
  page.useSignupPromptStore.getState().open({ reason: "account" });
  const pending = page.rememberPendingAction(save(7), NOW);
  // The popup's emailed link goes back to this page.
  expect(pending.returnTo).toBe("/events?school=uwaterloo");

  page.useSignupPromptStore.getState().settle(true);
  // Another event's button, or another kind of action, is not what was asked.
  expect(resume(page, save(8)).carried).toBe(false);
  expect(resume(page, notifyMe(7)).carried).toBe(false);
  expect(resume(page, save(7))).toEqual({ carried: true, ran: [save(7)] });
  expect(resume(page, save(7)).carried).toBe(false);
  expect(resume(loadPage(browser), save(7)).carried).toBe(false);
  expect(browser.storage.has(KEY)).toBe(false);
});

test("Google round trip: the page that comes back reopens what it showed, then the control finishes", () => {
  const browser = fakeBrowser();
  const asking = loadPage(browser);
  const drawer = asking.registerPageSnapshot("eventsPageDrawer", () => 412);
  asking.registerPageSnapshot("eventFilters", () => ({ view: "map" }));
  asking.rememberPendingAction(notifyMe(412), NOW);
  drawer();
  // Still on screen where it was asked, nothing is put back.
  expect(asking.pageToRestore("eventsPageDrawer", "/events", NOW)).toBeUndefined();

  // The page loads again, signed in, after Google (or a phone reloading it meanwhile).
  const back = loadPage(browser);
  expect(back.pageToRestore("eventsPageDrawer", "/events/", NOW + 60_000)).toBe(412);
  expect(back.pageToRestore("eventFilters", "/events", NOW + 60_000)).toEqual({ view: "map" });
  expect(back.pageToRestore("eventsPageDrawer", "/clubs", NOW + 60_000)).toBeUndefined();
  expect(resume(back, notifyMe(412), false, NOW + 60_000)).toEqual({ carried: true, ran: [notifyMe(412)] });
  // Done, a later reload shows the page as it is.
  expect(loadPage(browser).pageToRestore("eventsPageDrawer", "/events", NOW + 90_000)).toBeUndefined();
});

test("emailed link in a new tab: the new tab finishes it, and the tab that asked does not do it twice", () => {
  const browser = fakeBrowser();
  const asking = loadPage(browser);
  asking.rememberPendingAction({ kind: "freeTicket", eventId: 9, dateId: "d2" }, NOW);

  const linkTab = loadPage(browser);
  const { carried, ran } = resume(linkTab, { kind: "freeTicket", eventId: 9, dateId: "d1" }, false, NOW + 120_000);
  // The date asked for wins over the one the card shows by default.
  expect(carried).toBe(true);
  expect(ran).toEqual([{ kind: "freeTicket", eventId: 9, dateId: "d2" }]);
  expect(resume(asking, { kind: "freeTicket", eventId: 9, dateId: "d2" }, false, NOW + 121_000).carried).toBe(false);
});

test("an ask already done for the account (saved on another device) is dropped, not repeated", () => {
  const browser = fakeBrowser();
  const page = loadPage(browser);
  page.rememberPendingAction(save(7), NOW);
  expect(resume(page, save(7), true)).toEqual({ carried: false, ran: [] });
  expect(browser.storage.has(KEY)).toBe(false);
});

test("an expired ask never runs, and is cleared", () => {
  const browser = fakeBrowser();
  const page = loadPage(browser);
  page.rememberPendingAction({ kind: "followClub", clubId: 3 }, NOW);
  const later = NOW + PENDING_ACCOUNT_ACTION_MS + 1;
  expect(loadPage(browser).pageToRestore("anything", "/events", later)).toBeUndefined();
  expect(resume(loadPage(browser), { kind: "followClub", clubId: 3 }, false, later).carried).toBe(false);
  expect(browser.storage.has(KEY)).toBe(false);
});

test("closing the popup without signing in drops the ask", () => {
  const browser = fakeBrowser();
  const page = loadPage(browser);
  page.useSignupPromptStore.getState().open({ reason: "account" });
  page.rememberPendingAction({ kind: "savePosition", positionId: 5 }, NOW);
  page.useSignupPromptStore.getState().settle(false);
  expect(browser.storage.has(KEY)).toBe(false);
  expect(resume(page, { kind: "savePosition", positionId: 5 }).carried).toBe(false);
  expect(browser.document.cookie).toContain("wat2do_signup_dismissed=1");
});

test("a newer ask replaces an older one", () => {
  const browser = fakeBrowser();
  const page = loadPage(browser);
  page.rememberPendingAction(save(1), NOW);
  browser.location.pathname = "/clubs";
  browser.location.search = "";
  page.rememberPendingAction({ kind: "followClub", clubId: 2 }, NOW + 1000);
  expect(resume(page, save(1), false, NOW + 2000).carried).toBe(false);
  expect(page.readPendingAction(NOW + 2000)?.returnTo).toBe("/clubs");
  expect(resume(page, { kind: "followClub", clubId: 2 }, false, NOW + 2000).carried).toBe(true);
});

test("a browser that keeps nothing still finishes the ask on the page that made it", () => {
  const browser = fakeBrowser();
  browser.window.localStorage.setItem = () => {
    throw new Error("QuotaExceededError");
  };
  const page = loadPage(browser);
  page.rememberPendingAction(save(7), NOW);
  expect(resume(page, save(7))).toEqual({ carried: true, ran: [save(7)] });
  expect(resume(page, save(7)).carried).toBe(false);
});
