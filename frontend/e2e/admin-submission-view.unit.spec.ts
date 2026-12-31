import { expect, test } from "@playwright/test";
import { existsSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import type { EventSubmission } from "../src/shared/types";

const require = createRequire(import.meta.url);
// The test runner's own module loader turns JSX into its component-test objects,
// so the sheet is rendered with the plain CommonJS React and every source file
// is transpiled here, as event-view-rendering.unit.spec.ts does.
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
      if (id === "react-i18next") return { useTranslation: () => ({ t: (key: string) => key, i18n: { language: "en" } }) };
      if (id === "@/shared/hooks/useSchoolDirectory") return {
        useSchoolDirectory: () => ({ getSchoolTimezone: () => "America/Toronto", schoolBySlug: new Map() }),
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
const { buildSubmittedPreviewEvent }: typeof import("../src/features/events/lib/previewEvent") =
  require("../src/features/events/lib/previewEvent");
const { submissionEventHref }: typeof import("../src/features/admin/lib/submissionEvent") =
  require("../src/features/admin/lib/submissionEvent");

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function openSite(origin: string) {
  const url = new URL(origin);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: {
      location: { origin: url.origin, protocol: url.protocol, hostname: url.hostname, port: url.port },
      matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    },
  });
}

test.afterAll(() => {
  if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
  else Reflect.deleteProperty(globalThis, "window");
});

const SUBMISSION: EventSubmission = {
  id: "3f0c5b1e-8a52-4a43-9d0e-6c1f0e7f9a11",
  school: "utsc",
  clubName: "UTSC Chess Club",
  eventData: {
    title: "Blitz night",
    description: "Ten-minute games.",
    location: "Highland Hall",
    map_location: "Highland Hall",
    occurrences: [{ dtstart_utc: "2030-12-01T23:00:00Z", dtend_utc: "2030-12-02T01:00:00Z", tz: "America/Toronto" }],
    price: 5,
    food: ["pizza"],
    registration: true,
    source_url: "https://instagram.com/p/abc",
    source_image_url: "https://cdn.example.com/poster.png",
    category: "Games",
    club_id: 812,
    ig_handle: "utscchess",
    cancelled: false,
  },
  submittedBy: "lead@utoronto.ca",
  submittedByEmail: "lead@utoronto.ca",
  userId: null,
  submittedAt: "2030-11-20T15:00:00Z",
  reviewedAt: null,
  status: "pending",
  eventId: null,
};

test("a submission previews as the event its approval would publish", () => {
  const event = buildSubmittedPreviewEvent({
    school: SUBMISSION.school,
    eventData: SUBMISSION.eventData,
    club: {
      id: 812, club_name: "Chess Club at UTSC", status: "approved", categories: [], club_page: "",
      ig: "utscchess", discord: null, club_type: "club", school: "utsc", logo_url: "https://cdn.example.com/logo.png",
      verified: true,
    },
    clubName: SUBMISSION.clubName,
    submittedAt: SUBMISSION.submittedAt,
  });
  // Never a real event id, so the page records no view and loads no tickets or attendees for it.
  expect(event.id).toBeLessThan(0);
  expect(event).toMatchObject({
    school: "utsc",
    title: "Blitz night",
    description: "Ten-minute games.",
    price: 5,
    food: ["pizza"],
    registration: true,
    source_url: "https://instagram.com/p/abc",
    source_image_url: "https://cdn.example.com/poster.png",
    club: "Chess Club at UTSC",
    club_id: 812,
    club_logo_url: "https://cdn.example.com/logo.png",
    verified: true,
    added_at: "2030-11-20T15:00:00Z",
  });
  expect(event.occurrences?.[0]).toMatchObject({
    dtstart_utc: "2030-12-01T23:00:00Z",
    dtend_utc: "2030-12-02T01:00:00Z",
  });
});

test("until its club loads, the preview names the club the submission names", () => {
  const event = buildSubmittedPreviewEvent({
    school: SUBMISSION.school,
    eventData: SUBMISSION.eventData,
    club: undefined,
    clubName: SUBMISSION.clubName,
    submittedAt: SUBMISSION.submittedAt,
  });
  expect(event.club).toBe("UTSC Chess Club");
  expect(event.verified).toBe(false);
});

test("only an approved submission whose event still exists links to it, on its school's site", () => {
  openSite("https://uwaterloo.wat2do.io");
  expect(submissionEventHref(SUBMISSION)).toBeNull();
  expect(submissionEventHref({ ...SUBMISSION, status: "approved", eventId: null })).toBeNull();
  expect(submissionEventHref({ ...SUBMISSION, status: "approved", eventId: 9041 })).toBe(
    "https://utsc.wat2do.io/events/9041",
  );
  expect(submissionEventHref({ ...SUBMISSION, school: "uwaterloo", status: "approved", eventId: 9041 })).toBe(
    "/events/9041",
  );
});

const CLUB = {
  id: 812, club_name: "Chess Club at UTSC", status: "approved", categories: [], club_page: "",
  ig: "utscchess", discord: null, club_type: "club", school: "utsc", logo_url: "https://cdn.example.com/logo.png",
  verified: true,
};

/** The review sheet as an admin on uwaterloo's site sees it, with its club loaded. */
function renderSheet(submission: EventSubmission) {
  // Modules load as on the server, with no window; the render then runs on uwaterloo's site.
  Reflect.deleteProperty(globalThis, "window");
  const { SubmissionDetailsDrawer } = load("features/admin/components/submissions/SubmissionDetailsDrawer") as {
    SubmissionDetailsDrawer: (props: object) => unknown;
  };
  const { TooltipProvider } = load("shared/ui/tooltip") as { TooltipProvider: (props: object) => unknown };
  const { queryKeys } = load("shared/lib/queryKeys") as typeof import("../src/shared/lib/queryKeys");
  const client = new QueryClient();
  client.setQueryData(queryKeys.clubs.detail(CLUB.id), CLUB);
  openSite("https://uwaterloo.wat2do.io");
  return renderToStaticMarkup(
    createElement(QueryClientProvider, { client },
      createElement(TooltipProvider, null,
        createElement(SubmissionDetailsDrawer, {
          submission, isOpen: true, onClose() {}, onApprove() {}, onRejectClick() {},
        }))),
  );
}

function text(html: string) {
  return html.replace(/<[^>]+>/g, " ").replace(/&quot;/g, '"').replace(/&#x27;/g, "'").replace(/\s+/g, " ");
}

test("the review sheet shows the submission as its event page, inert, then every value it holds", () => {
  const html = renderSheet(SUBMISSION);
  const preview = html.slice(html.indexOf("admin.eventPagePreview"), html.indexOf("admin.submittedFields"));
  // The event page's own layout: the title heading, the date, place, food, cost and registration facts,
  // the main action card, About and its source link, and the host with the club's loaded name.
  expect(preview).toContain('aria-hidden="true"');
  expect(preview).toContain('<h1 dir="auto" class="text-2xl font-bold leading-tight sm:text-3xl">Blitz night</h1>');
  for (const shown of [
    "Highland Hall", "$5", "common.registrationRequired", "events.notifyMe.action", "events.aboutEvent",
    "Ten-minute games.", "events.sourceUrl", "https://instagram.com/p/abc", "events.hostedBy", "Chess Club at UTSC",
  ]) expect(text(preview)).toContain(shown);
  // Every stored field, by the name the API stores it under, and the whole record.
  const fields = text(html.slice(html.indexOf("admin.submittedFields")));
  for (const name of [...Object.keys(SUBMISSION.eventData), "id", "status", "school", "club_name",
    "submitted_by_email", "user_id", "submitted_at", "reviewed_at", "rejection_reason", "event_id"]) {
    expect(fields).toContain(` ${name} `);
  }
  for (const value of ["utscchess", "https://cdn.example.com/poster.png", "pizza", "lead@utoronto.ca",
    "2030-11-20T15:00:00Z", '"tz":"America/Toronto"']) expect(fields).toContain(value);
  // Pending: the review actions, and nothing to open yet.
  expect(html).toContain("admin.approve");
  expect(html).toContain("admin.reject");
  expect(html).not.toContain("admin.viewEvent");
});

test("once approved, the sheet links the published event on its school's site and offers no review", () => {
  const html = renderSheet({ ...SUBMISSION, status: "approved", reviewedAt: "2030-11-21T15:00:00Z", eventId: 9041 });
  expect(html).toMatch(/<a [^>]*href="https:\/\/utsc\.wat2do\.io\/events\/9041"[^>]*target="_blank"[^>]*>.*admin\.viewEvent<\/a>/);
  expect(html).not.toContain("admin.approve<");
  expect(html).not.toContain("admin.reject<");
});
