import { expect, type Page } from "@playwright/test";
import { test } from "next/experimental/testmode/playwright.js";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import { mockApi, posterAnswer } from "./api-fixture";
import { installMocks, openGates } from "./campus-fixture";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";

const VISITOR_EMAIL = "visitor@uwaterloo.ca";
const VISITOR_TOKEN = "visitor-token";
const ONE_PIXEL_PNG = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+/p9sAAAAASUVORK5CYII=", "base64");

/** A signed-out visitor, and the email-code sign-in the form's dialog runs for them. */
async function signedOutVisitor(page: Page, next: NextFixture) {
  await page.addInitScript(key => localStorage.setItem(key, "en"), STORAGE_KEYS.LANGUAGE);
  await installMocks(page, next, openGates(), () => false);
  await mockApi(page, next, url => url.pathname === "/api/auth/send-otp", async () => ({ json: { message: "sent" } }));
  await mockApi(page, next, url => url.pathname === "/api/auth/verify-otp", async () => ({ json: {
    access_token: VISITOR_TOKEN, token_type: "bearer", expires_in: 3600,
    user_id: "visitor-user", school: "uwaterloo", onboarding_required: true,
  } }));
  await mockApi(page, next, url => url.pathname === "/api/users/me", async () => ({ json: {
    id: "visitor-user", email: VISITOR_EMAIL, full_name: null, avatar_url: null, faculty: null,
    school: "uwaterloo", interests: [], is_first_year: false, role: "user",
    payout_email: null, promoter_tos_accepted_at: null, promoter_tos_version: null,
  } }));
  await mockApi(page, next, url => url.pathname === "/api/clubs/mine", async () => ({ json: [] }));
}

/** Signs in through the dialog a form opens when it is sent signed out; the form stays underneath. */
async function signInOverTheForm(page: Page) {
  const signIn = page.getByRole("dialog");
  await signIn.getByRole("textbox", { name: "Email address" }).fill(VISITOR_EMAIL);
  await signIn.getByRole("button", { name: "Continue", exact: true }).click();
  await signIn.getByRole("textbox", { name: "Verification code", exact: true }).fill("123456");
  await expect(signIn).toHaveCount(0);
}

async function clubDirectory(page: Page) {
  await page.route("**/api/discovery?**", route => route.fulfill({ json: {
    items: [{ id: 7, club_name: "Visitor Club", club_type: "independent", status: "approved", school: "uwaterloo", ig: "visitorclub", categories: [], club_page: "" }],
    generated_at: 1, total: 1, page: 1, page_size: 1, total_pages: 1,
  } }));
}

/** How often a form sent its picture on its own. */
async function countUploads(page: Page, next: NextFixture) {
  let count = 0;
  await mockApi(page, next, url => url.pathname === "/api/uploads/event-image", async () => {
    count += 1;
    return { json: { url: "https://example.com/sent-again.png" } };
  });
  return () => count;
}

for (const path of ["/events/submit", "/positions/submit"]) {
  test(`signed-out visitors can open ${path} and fill it in before signing in`, async ({ page, next }) => {
    await page.setViewportSize({ width: 390, height: 844 });
    await signedOutVisitor(page, next);
    await mockApi(page, next, url => url.pathname === "/api/ai/parse-event-image", async () => posterAnswer({
      title: "Visitor Event", location: "Campus", club_id: 7, category: "Arts & Culture", occurrences: [],
    }, "https://example.com/flyer.png"));
    await page.goto(path);
    if (path === "/positions/submit") {
      await page.getByRole("button", { name: "Skip and fill in manually" }).click();
    }
    if (path === "/events/submit") {
      // Events always start from a flyer, so only positions offer a skip.
      await expect(page.getByRole("button", { name: "Skip and fill in manually" })).toHaveCount(0);
      await page.locator('input[type="file"]').setInputFiles({ name: "flyer.png", mimeType: "image/png", buffer: ONE_PIXEL_PNG });
    }
    // The form asks for sign-in only when it is sent, so it has no email of its own.
    const form = page.locator("form").filter({ has: page.getByRole("button", { name: "Submit for Review", exact: true }) });
    await expect(form).toBeVisible();
    await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
    // Check actual mobile geometry after parsing, including nested field groups.
    const layout = await form.evaluate(element => {
      const controls = [...element.querySelectorAll<HTMLElement>(
        '[data-slot="field"] > input, [data-slot="field"] > textarea, [data-slot="field"] > button',
      )].filter(control => control.getBoundingClientRect().height > 0);
      const fields = controls.map(control => control.parentElement!.getBoundingClientRect());
      return {
        overflowing: controls.some(control => {
          const bounds = control.getBoundingClientRect();
          return bounds.left < 0 || bounds.right > window.innerWidth;
        }),
        gaps: fields.slice(1).map((field, index) => field.top - fields[index].bottom),
      };
    });
    expect(layout.overflowing).toBe(false);
    // Section headings, images, and helper text may create larger gaps.
    // Every consecutive field must still have the shared 20px minimum rhythm.
    for (const gap of layout.gaps) expect(gap).toBeGreaterThanOrEqual(19);
    await expect(page).toHaveURL(new RegExp(path + "$"));
  });
}

test("a signed-out visitor sends a position after signing in over the form, and it waits for review", async ({ page, next }) => {
  await signedOutVisitor(page, next);
  await clubDirectory(page);
  const submissions: Record<string, unknown>[] = [];
  await mockApi(page, next, url => url.pathname === "/api/position-submissions/", async request => {
    expect(request.headers.get("authorization")).toBe(`Bearer ${VISITOR_TOKEN}`);
    const payload = await request.json();
    submissions.push(payload);
    return { status: 201, json: { id: "visitor-submission", status: "pending", ...payload } };
  });
  await page.goto("/positions/submit");
  await page.getByRole("button", { name: "Skip and fill in manually" }).click();
  await page.getByRole("combobox", { name: "Instagram handle" }).fill("visitorclub");
  await page.getByRole("textbox", { name: "Position title" }).fill("Outreach Lead");
  await page.getByRole("textbox", { name: /^Description/ }).fill("Coordinate club outreach.");
  await page.getByRole("textbox", { name: "Source link" }).fill("https://example.com/role");
  await page.getByRole("button", { name: "Submit for Review", exact: true }).click();
  expect(submissions).toHaveLength(0);
  await signInOverTheForm(page);
  await expect(page.getByRole("status").filter({ hasText: "Position submitted for review." })).toHaveText("Position submitted for review.");
  expect(submissions).toHaveLength(1);
  expect(submissions[0]).toMatchObject({ submitted_by_email: VISITOR_EMAIL, position_data: { club_id: 7, title: "Outreach Lead" } });
  expect(submissions[0]).not.toHaveProperty("user_id");
});

test("a position poster prefills the form and is submitted with the position", async ({ page, next }) => {
  await signedOutVisitor(page, next);
  await clubDirectory(page);
  await mockApi(page, next, url => url.pathname === "/api/ai/parse-position-image", async () => posterAnswer({
    title: "Outreach Lead", description: "Coordinate club outreach.", position_type: "committee", requirements: [],
  }, "https://example.com/poster.png"));
  const uploads = await countUploads(page, next);
  const submissions: Record<string, unknown>[] = [];
  await mockApi(page, next, url => url.pathname === "/api/position-submissions/", async request => {
    const payload = await request.json();
    submissions.push(payload);
    return { status: 201, json: { id: "poster-submission", status: "pending", ...payload } };
  });
  await page.goto("/positions/submit");
  await expect(page.getByRole("heading", { name: "Upload Position Poster" })).toBeVisible();
  await page.locator('input[type="file"]').setInputFiles({ name: "poster.png", mimeType: "image/png", buffer: ONE_PIXEL_PNG });
  await expect(page.getByRole("textbox", { name: "Position title" })).toHaveValue("Outreach Lead");
  await page.getByRole("combobox", { name: "Instagram handle" }).fill("visitorclub");
  await page.getByRole("textbox", { name: "Source link" }).fill("https://example.com/role");
  await page.getByRole("button", { name: "Submit for Review", exact: true }).click();
  await signInOverTheForm(page);
  await expect(page.getByRole("status").filter({ hasText: "Position submitted for review." })).toBeVisible();
  expect(submissions[0]).toMatchObject({ position_data: { club_id: 7, title: "Outreach Lead", source_image_url: "https://example.com/poster.png" } });
  // It was stored while it was read, so nobody waits for it to be sent again.
  expect(uploads()).toBe(0);
});

test("the form is open while its poster is read, and keeps what was typed meanwhile", async ({ page, next }) => {
  await signedOutVisitor(page, next);
  await clubDirectory(page);
  let answer!: () => void;
  const reading = new Promise<void>(resolve => { answer = resolve; });
  await mockApi(page, next, url => url.pathname === "/api/ai/parse-event-image", async request => {
    expect(request.headers.get("accept")).toBe("text/event-stream");
    await reading;
    return posterAnswer({
      title: "Poster Title", description: "What the poster says.", location: "", club_id: 7, occurrences: [],
    }, null, [{ title: "Poster Title" }]);
  });
  await page.goto("/events/submit");
  await page.locator('input[type="file"]').setInputFiles({ name: "flyer.png", mimeType: "image/png", buffer: ONE_PIXEL_PNG });
  // A mocked request never says that it was sent, so the line may still be on the upload.
  const status = page.getByRole("status").filter({ hasText: /(Uploading|Reading) the poster/ });
  await expect(status).toBeVisible();
  await expect(page.getByRole("img", { name: "Poster preview" })).toBeVisible();
  const title = page.getByRole("textbox", { name: /Event Title/ });
  await title.fill("My own title");
  answer();
  await expect(page.getByRole("textbox", { name: /^Description/ })).toHaveValue("What the poster says.");
  await expect(title).toHaveValue("My own title");
  await expect(status).toHaveCount(0);
  // It names no date and no place, and the form says so instead of making one up.
  await expect(page.getByText("Not on the poster", { exact: true })).toHaveCount(2);
});

test("a signed-out visitor fills in a club, then signs in over the form to send it", async ({ page, next }) => {
  await signedOutVisitor(page, next);
  const created: Record<string, unknown>[] = [];
  await mockApi(page, next, url => url.pathname === "/api/clubs/", async request => {
    if (request.method !== "POST") return { json: { items: [], total: 0, page: 1, page_size: 100, total_pages: 1 } };
    expect(request.headers.get("authorization")).toBe(`Bearer ${VISITOR_TOKEN}`);
    const payload = await request.json();
    created.push(payload);
    return { status: 201, json: { id: 9, status: "pending", created_at: new Date().toISOString(), position_count: 0, ...payload } };
  });

  await page.goto("/clubs/new");
  await expect(page.getByRole("textbox", { name: "Email address" })).toHaveCount(0);
  await page.getByRole("textbox", { name: "Club Name" }).fill("Visitor Club");
  await page.getByRole("button", { name: "Arts", exact: true }).click();
  await page.getByRole("button", { name: "Add club", exact: true }).click();
  await signInOverTheForm(page);

  await expect.poll(() => created.length).toBe(1);
  expect(created[0]).toMatchObject({ club_name: "Visitor Club", categories: ["Arts & Culture"], submitted_by_email: VISITOR_EMAIL });
});

/** One of a form's two parts, by its heading. */
const part = (page: Page, heading: "Required Information" | "Optional Details") =>
  page.locator('[data-slot="form-section"]').filter({ has: page.getByRole("heading", { name: heading, exact: true }) });

test("a position asks for its link before the optional details, and a submit shows the first missing field", async ({ page, next }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedOutVisitor(page, next);
  await clubDirectory(page);
  await page.goto("/positions/submit");
  await page.getByRole("button", { name: "Skip and fill in manually" }).click();
  const required = part(page, "Required Information");
  await expect(required.getByRole("combobox", { name: "Instagram handle" })).toBeVisible();
  await expect(required.getByRole("textbox")).toHaveCount(3);
  await expect(required.getByRole("textbox", { name: "Source link" })).toBeVisible();
  await expect(part(page, "Optional Details").getByText("*", { exact: true })).toHaveCount(0);

  const send = page.getByRole("button", { name: "Submit for Review", exact: true });
  await send.click();
  const handle = page.getByRole("combobox", { name: "Instagram handle" });
  await expect(handle).toBeFocused();
  await expect(handle).toBeInViewport();
  for (const words of ["Club is required", "Title is required", "Please fill in this field.", "This needs to be a link, like instagram.com/p/abc."]) {
    await expect(required.getByText(words, { exact: true })).toBeVisible();
  }

  await handle.fill("visitorclub");
  await page.getByRole("textbox", { name: "Position title" }).fill("Outreach Lead");
  await page.getByRole("textbox", { name: /^Description/ }).fill("Coordinate club outreach.");
  await send.click();
  await expect(page.getByRole("textbox", { name: "Source link" })).toBeFocused();
  await expect(page.getByRole("dialog")).toHaveCount(0);
});

test("an event's poster is its first required field, and a submit without it goes there", async ({ page, next }) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await signedOutVisitor(page, next);
  await clubDirectory(page);
  await mockApi(page, next, url => url.pathname === "/api/ai/parse-event-image", async () => posterAnswer({
    title: "Visitor Event", location: "Campus", occurrences: [{ dtstart_local: "2027-01-14T18:00", dtend_local: "" }],
  }, "https://example.com/flyer.png"));
  await page.goto("/events/submit");
  await page.locator('input[type="file"]').setInputFiles({ name: "flyer.png", mimeType: "image/png", buffer: ONE_PIXEL_PNG });
  const required = part(page, "Required Information");
  await expect(required.getByRole("img", { name: "Poster preview" })).toBeVisible();
  await expect(part(page, "Optional Details").getByText("*", { exact: true })).toHaveCount(0);

  await required.getByRole("button", { name: "Delete" }).click();
  await expect(page.getByText("Poster image is required")).toHaveCount(0);
  await page.getByRole("button", { name: "Submit for Review", exact: true }).click();
  const upload = required.getByRole("button", { name: "Click to upload image" });
  await expect(upload).toBeFocused();
  await expect(upload).toBeInViewport();
  await expect(required.getByText("Poster image is required", { exact: true })).toBeVisible();
  await expect(required.getByText("Club is required", { exact: true })).toBeVisible();
});

test("an empty club form and an empty message are never sent, and say what is missing", async ({ page, next }) => {
  await signedOutVisitor(page, next);
  await page.goto("/clubs/new");
  await page.getByRole("button", { name: "Add club", exact: true }).click();
  await expect(page.getByRole("textbox", { name: "Club Name" })).toBeFocused();
  await expect(page.getByText("Club name is required", { exact: true })).toBeVisible();
  await expect(page.getByText("At least one category is required", { exact: true })).toBeVisible();
  await expect(page.getByRole("dialog")).toHaveCount(0);

  await page.goto("/about");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await expect(page.locator("#contact-email")).toBeFocused();
  await expect(page.getByText("Enter a valid email address.", { exact: true })).toBeVisible();
  await expect(page.getByText("Please fill in this field.", { exact: true })).toBeVisible();
});
