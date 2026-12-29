import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import { PREVIEW_EMAIL_HASH } from "../src/features/auth/lib/previewAccount";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EXECUTIVE, Gate, VIEWPORTS, cacheSignIn, installMocks, settle } from "./campus-fixture";

/*
 * The message bubble in the built site: where it stands, when it makes way, and
 * what it sends. Only the preview account has it (`useQuickUi`). The pictures it
 * takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";

// Not by role: a dialog takes the page behind it out of the accessibility tree, seen or not.
const bubble = (page: Page) => page.locator("button[aria-label='Send us a message']");
const panel = (page: Page) => page.getByRole("dialog", { name: "Tell us" });
const textBox = (page: Page) => panel(page).getByRole("textbox", { name: "Paste a link or write to us" });
const emailBox = (page: Page) => panel(page).getByRole("textbox", { name: "Email, if you want an answer" });
/** The message itself, not the challenge its proof of work answers. */
const nextMessage = async (page: Page) => {
  const request = await page.waitForRequest(sent => sent.method() === "POST" && /\/api\/site-messages/.test(sent.url()));
  return request.postDataJSON() as Record<string, unknown>;
};
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** The cookie a browser keeps once the preview account has signed in on it. */
const previewing = (page: Page) =>
  page.context().addCookies([{ name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE }]);

/** Makes this address the preview account's: the real one is kept only as a hash. */
const asPreviewAccount = (page: Page, email: string) =>
  page.addInitScript(([address, hash]) => {
    const digest = crypto.subtle.digest.bind(crypto.subtle);
    crypto.subtle.digest = async (algorithm, data) =>
      new TextDecoder().decode(data) === address
        ? Uint8Array.from(hash.match(/../g)!, byte => parseInt(byte, 16)).buffer
        : digest(algorithm, data);
  }, [email, PREVIEW_EMAIL_HASH] as const);

function openGates() {
  const gates = { data: new Gate(), late: new Gate() };
  gates.data.open();
  gates.late.open();
  return gates;
}

for (const [name, viewport] of Object.entries(VIEWPORTS)) {
  for (const theme of ["dark", "light"] as const) {
    test.describe(`message bubble (${name}, ${theme})`, () => {
      test.use({ viewport });

      test.beforeEach(async ({ page }) => {
        await previewing(page);
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      });

      test("a visitor sends a message and closes the panel by keyboard", async ({ page, next }) => {
        await installMocks(page, next, openGates(), () => false);
        await page.goto(`${BASE}/events`);
        await expect(bubble(page)).toBeVisible();
        await settle(page);
        await expect(panel(page)).toHaveCount(0);
        await picture(page, "bubble");

        await bubble(page).click();
        await expect(panel(page)).toBeVisible();
        await expect(textBox(page)).toBeFocused();
        await settle(page);
        await picture(page, "panel");

        await textBox(page).fill("  instagram.com/p/abc <b>tonight</b> ");
        await emailBox(page).fill("student@example.com");
        const sending = nextMessage(page);
        await panel(page).getByRole("button", { name: "Send", exact: true }).click();
        expect(await sending).toMatchObject({
          proof: expect.any(String),
          body: "instagram.com/p/abc <b>tonight</b>",
          page_path: "/events",
          email: "student@example.com",
        });
        await expect(panel(page).getByText("instagram.com/p/abc <b>tonight</b>")).toBeVisible();
        await expect(panel(page).getByText("Thanks, we got it! A person will take a look.")).toBeInViewport();
        await expect(panel(page).getByText("AI helper")).toHaveCount(0);
        await expect(textBox(page)).toHaveValue("");
        await settle(page);
        await picture(page, "sent");

        const box = (await panel(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(bubble(page)).toBeFocused();
      });

      test("the AI helper answers each message of one conversation", async ({ page, next }) => {
        const messageReply = "Thanks! What time does Chess night start, and where is it?";
        await installMocks(page, next, openGates(), () => false, { messageReply });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);

        const conversations = [];
        for (const body of ["You missed Chess night on Friday", "7 pm in the student centre"]) {
          const sending = nextMessage(page);
          await textBox(page).fill(body);
          await textBox(page).press("Enter");
          conversations.push((await sending).conversation_id);
          await expect(panel(page).getByText(body)).toBeVisible();
          await expect(textBox(page)).toHaveValue("");
        }
        expect(conversations[0]).toEqual(expect.any(String));
        expect(conversations[1]).toBe(conversations[0]);
        await expect(panel(page).getByText("AI helper")).toHaveCount(2);
        await expect(panel(page).getByText(messageReply).last()).toBeInViewport();
        await expect(panel(page).getByText("Thanks, we got it! A person will take a look.")).toHaveCount(0);
        await settle(page);
        await picture(page, "answered");
      });
    });
  }

  test.describe(`message bubble's place (${name})`, () => {
    test.use({ viewport });

    test("it stands under the arrow and makes way for dialogs and the map", async ({ page, next }) => {
      await previewing(page);
      await installMocks(page, next, openGates(), () => false);
      await page.goto(`${BASE}/events`);
      await expect(bubble(page)).toBeVisible();
      await settle(page);

      await page.locator(".main-content-grid").evaluate(scroller => scroller.scrollTo({ top: 1200 }));
      const arrow = page.getByRole("button", { name: "Back to top" });
      await expect(arrow).toHaveCSS("opacity", "1");
      const arrowBox = (await arrow.boundingBox())!;
      const bubbleBox = (await bubble(page).boundingBox())!;
      expect(arrowBox.y + arrowBox.height).toBeLessThan(bubbleBox.y);
      await picture(page, "under-the-arrow");

      await page.keyboard.press("Control+k");
      await expect(page.getByRole("dialog")).toBeVisible();
      await expect(bubble(page)).toBeHidden();
      await page.keyboard.press("Escape");
      await expect(bubble(page)).toBeVisible();

      if (name === "mobile") {
        await page.getByRole("button", { name: "Open navigation menu" }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(bubble(page)).toBeHidden();
        await page.keyboard.press("Escape");
        await expect(bubble(page)).toBeVisible();
      }

      await page.getByRole("combobox", { name: "Event view" }).click();
      await page.getByRole("option", { name: "Map", exact: true }).click();
      await expect(bubble(page)).toHaveCount(0);
    });

    test("an account's message needs no email", async ({ page, next }) => {
      await asPreviewAccount(page, EXECUTIVE.email);
      await cacheSignIn(page, EXECUTIVE);
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE });
      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      await expect(textBox(page)).toBeVisible();
      await expect(emailBox(page)).toHaveCount(0);
      await settle(page);
      await picture(page, "signed-in");

      const sending = nextMessage(page);
      await textBox(page).fill("Hi");
      await textBox(page).press("Enter");
      const sent = await sending;
      expect(sent).toMatchObject({ body: "Hi", page_path: "/clubs" });
      expect(sent).not.toHaveProperty("email");
    });

    test("a visitor has no bubble", async ({ page, next }) => {
      await installMocks(page, next, openGates(), () => false);
      await page.goto(`${BASE}/clubs`);
      await settle(page);
      await expect(bubble(page)).toHaveCount(0);
    });

    test("another account has no bubble, even in the preview account's browser", async ({ page, next }) => {
      await previewing(page);
      await cacheSignIn(page, EXECUTIVE);
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE });
      await page.goto(`${BASE}/clubs`);
      await settle(page);
      await expect(bubble(page)).toHaveCount(0);
    });
  });
}
