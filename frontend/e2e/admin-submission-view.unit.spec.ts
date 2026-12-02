import { expect, test } from "@playwright/test";
import { createRequire } from "node:module";
import type { EventSubmission } from "../src/shared/types";

const require = createRequire(import.meta.url);
const { buildSubmittedPreviewEvent }: typeof import("../src/features/events/lib/previewEvent") =
  require("../src/features/events/lib/previewEvent");
const { submissionEventHref }: typeof import("../src/features/admin/lib/submissionEvent") =
  require("../src/features/admin/lib/submissionEvent");

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");

function openSite(origin: string) {
  const url = new URL(origin);
  Object.defineProperty(globalThis, "window", {
    configurable: true,
    value: { location: { origin: url.origin, protocol: url.protocol, hostname: url.hostname, port: url.port } },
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
