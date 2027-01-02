import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, EXECUTIVE, Gate, POSITIONS, VIEWPORTS, asPreviewAccount, cacheSignIn, installMocks, openGates, settle, type MessageAnswer } from "./campus-fixture";

/*
 * The message bubble in the built site: where it stands, when it makes way, and
 * what it sends. Only the preview account has it (`useQuickUi`). The pictures it
 * takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const SCREENS = { mobile: VIEWPORTS.mobile, desktop: { width: 1280, height: 800 } };

// Not by role: a dialog takes the page behind it out of the accessibility tree, seen or not.
const bubble = (page: Page) => page.locator("button[aria-label='Ask Minnie']");
const panel = (page: Page) => page.getByRole("dialog", { name: "Ask Minnie" });
const textBox = (page: Page) => panel(page).getByRole("textbox", { name: "Ask anything" });
const sendButton = (page: Page) => panel(page).getByRole("button", { name: "Send", exact: true });
const conversation = (page: Page) => panel(page).getByRole("log");
/** What a screen reader hears once while an answer is on its way. */
const waiting = (page: Page) => conversation(page).getByText("Minnie is writing an answer");
/** The step that is shown: the newest words of the line, as the last ones may still be leaving. */
const step = (page: Page) => conversation(page).locator("[data-slot=step-line] > span > span").last();
const PERSON_ANSWERS = "Thanks, we got it! A person will take a look.";
const LEAVE_EMAIL = "Type your email here if you want a reply.";
/** The message itself, not the challenge its proof of work answers. */
const nextMessage = async (page: Page) => {
  const request = await page.waitForRequest(sent => sent.method() === "POST" && /\/api\/site-messages/.test(sent.url()));
  return request.postDataJSON() as Record<string, unknown>;
};
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });

/** Answers from inside the page, where a test tells one event at a time by `tell`. */
async function answerStepByStep(page: Page) {
  await page.addInitScript(() => {
    const original = window.fetch;
    window.fetch = async (input, init) => {
      if (init?.method !== "POST" || !/\/api\/site-messages\/?$/.test(String(input))) return original(input, init);
      const events = new ReadableStream<Uint8Array>({
        start(controller) {
          Object.assign(window, {
            tell(event: { type: string }) {
              controller.enqueue(new TextEncoder().encode(`data: ${JSON.stringify(event)}\n\n`));
              if (event.type === "answer") controller.close();
            },
          });
        },
      });
      return new Response(events, { status: 201, headers: { "Content-Type": "text/event-stream" } });
    };
  });
  return async (event: object) => {
    await page.waitForFunction(() => "tell" in window);
    await page.evaluate((told) => (window as unknown as { tell: (event: object) => void }).tell(told), event);
  };
}

/** The cookie a browser keeps once the preview account has signed in on it. */
const previewing = (page: Page) =>
  page.context().addCookies([{ name: STORAGE_KEYS.QUICK_UI, value: "1", url: BASE }]);

/** Sends `body` by the Enter key and returns what reached the API. */
async function say(page: Page, body: string) {
  const sending = nextMessage(page);
  await textBox(page).fill(body);
  await textBox(page).press("Enter");
  return sending;
}

/** How far below the conversation's top edge a line of it stands. */
async function depth(page: Page, line: Locator) {
  const [frame, box] = await Promise.all([conversation(page).boundingBox(), line.boundingBox()]);
  return Math.round(box!.y - frame!.y);
}

for (const [name, viewport] of Object.entries(SCREENS)) {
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

        await expect(conversation(page)).toHaveText(/^Hi, I'm Minnie!.* I'm an AI, and the team reads along\.$/);
        await expect(panel(page).getByRole("textbox")).toHaveCount(1);
        await expect(sendButton(page)).toBeDisabled();
        // Under 16px, a phone's browser zooms in on the box.
        await expect(textBox(page)).toHaveCSS("font-size", name === "mobile" ? "16px" : "14px");

        await textBox(page).fill("  instagram.com/p/abc <b>tonight</b> ");
        const sending = nextMessage(page);
        await sendButton(page).click();
        const sent = await sending;
        expect(sent).toMatchObject({
          proof: expect.any(String),
          body: "instagram.com/p/abc <b>tonight</b>",
          page_path: "/events",
          // This address names no school, and its pages show the default one.
          school: "uwaterloo",
        });
        expect(sent).not.toHaveProperty("email");
        await expect(conversation(page).getByText("instagram.com/p/abc <b>tonight</b>")).toBeVisible();
        await expect(conversation(page).getByText(PERSON_ANSWERS)).toBeInViewport();
        await expect(conversation(page).getByText(LEAVE_EMAIL)).toBeInViewport();
        await expect(conversation(page).getByText("Minnie", { exact: true })).toHaveCount(0);
        await expect(textBox(page)).toHaveValue("");
        await expect(textBox(page)).toBeFocused();
        await settle(page);
        await picture(page, "a-person-answers");

        const box = (await panel(page).boundingBox())!;
        expect(box.x).toBeGreaterThanOrEqual(0);
        expect(box.x + box.width).toBeLessThanOrEqual(viewport.width);
        expect(box.y + box.height).toBeLessThanOrEqual(viewport.height);

        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await expect(bubble(page)).toBeFocused();
      });

      test("Minnie answers in place, with the events she names", async ({ page, next }) => {
        const answer: MessageAnswer = {
          reply: "Two for you tomorrow: Fall Formal Ticket Sales and Info Night, and an intro to machine learning.",
          events: EVENTS.slice(0, 2),
          gate: new Gate(),
        };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);

        const question = "What's on tomorrow?";
        const first = await say(page, question);
        const line = conversation(page).getByText(question);
        await expect(line).toBeVisible();
        await expect(textBox(page)).toHaveValue("");
        await expect(waiting(page)).toHaveCount(1);
        await expect(step(page)).toHaveText("Reading your message");
        // The next message can be typed, and waits.
        await textBox(page).fill("And on Friday?");
        await expect(sendButton(page)).toBeDisabled();
        await textBox(page).press("Enter");
        await expect(textBox(page)).toHaveValue("And on Friday?");
        await expect(line).toHaveCount(1);
        await settle(page);
        await picture(page, "waiting");
        const before = { panel: await panel(page).boundingBox(), line: await line.boundingBox() };

        answer.gate!.open();
        await expect(conversation(page).getByText(answer.reply!)).toBeInViewport();
        await expect(waiting(page)).toHaveCount(0);
        await expect(sendButton(page)).toBeEnabled();
        await settle(page);
        expect({ panel: await panel(page).boundingBox(), line: await line.boundingBox() }).toEqual(before);
        await expect(conversation(page).getByRole("link")).toHaveCount(2);
        for (const event of EVENTS.slice(0, 2)) {
          await expect(conversation(page).getByRole("link", { name: event.title })).toHaveAttribute("href", `/events/${event.id}`);
          await expect(conversation(page).getByText(event.club, { exact: true }).first()).toBeVisible();
          const place = conversation(page).getByText(event.location!, { exact: true });
          await expect(place).toBeVisible();
          // One line, however long the address: a card stays short enough to see the next one.
          expect(await place.evaluate((element) => element.clientHeight < 1.9 * Number.parseFloat(getComputedStyle(element).fontSize))).toBe(true);
        }
        await expect(conversation(page).getByText(/^Tomorrow, /)).toHaveCount(2);
        await picture(page, "answered");

        Object.assign(answer, { reply: "A person has to fix that one. What's your email, so the team can write back?", events: [] });
        const second = await say(page, "My club's page has the wrong logo");
        expect(first.conversation_id).toEqual(expect.any(String));
        expect(second.conversation_id).toBe(first.conversation_id);
        await expect(conversation(page).getByText(answer.reply!)).toBeInViewport();
        await expect(conversation(page).getByText("Minnie", { exact: true })).toHaveCount(1);
        await expect(conversation(page).getByText(PERSON_ANSWERS)).toHaveCount(0);
        // The newest message goes to the top, with its answer under it.
        await expect.poll(() => depth(page, conversation(page).getByText("My club's page has the wrong logo"))).toBeLessThan(30);
        await settle(page);
        await picture(page, "asks-for-an-email");

        Object.assign(answer, { reply: undefined, canWriteBack: true });
        await say(page, "student@example.com");
        await expect(conversation(page).getByText(PERSON_ANSWERS)).toBeInViewport();
        await expect(conversation(page).getByText(LEAVE_EMAIL)).toHaveCount(0);

        // Closed and opened again, the conversation is where it was.
        await page.keyboard.press("Escape");
        await expect(panel(page)).toHaveCount(0);
        await bubble(page).click();
        await expect(conversation(page).getByText(PERSON_ANSWERS)).toBeInViewport();
      });

      test("each step shows in one place as it happens, and the answer takes it over", async ({ page, next }) => {
        await installMocks(page, next, openGates(), () => false);
        const tell = await answerStepByStep(page);
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        await textBox(page).fill("Any pizza this week?");
        await textBox(page).press("Enter");

        const line = conversation(page).locator("[data-slot=step-line]");
        const places = [];
        for (const [event, words] of [
          [{ type: "reading" }, "Reading your message"],
          [{ type: "searching", listing: "events", words: "<i>pizza</i>", from: null, to: null }, "Searching events for \u2068<i>pizza</i>\u2069"],
          [{ type: "found", listing: "events", count: 6 }, "Found 6 events"],
          [{ type: "writing" }, "Writing"],
        ] as const) {
          await tell(event);
          await expect(step(page)).toHaveText(words);
          await settle(page);
          await picture(page, `step-${event.type}`);
          places.push(await line.boundingBox());
        }
        expect(places).toEqual(Array.from(places, () => places[0]));
        // Said once to a screen reader, not at every step.
        await expect(waiting(page)).toHaveCount(1);
        await expect(line).toHaveAttribute("aria-hidden", "true");

        await tell({ type: "answer", reply: "Six of them!", events: [], positions: [], can_write_back: true });
        const reply = conversation(page).getByText("Six of them!");
        await expect(reply).toBeVisible();
        await expect(waiting(page)).toHaveCount(0);
        await settle(page);
        await expect(line).toHaveCSS("opacity", "0");
        expect((await reply.boundingBox())!.y).toBe(places[0]!.y);
      });

      test("a message that did not reach us goes back to the box", async ({ page, next }) => {
        const answer: MessageAnswer = { refusal: "Too many messages. Try again in a few minutes.", gate: new Gate() };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);

        await say(page, "Is there anything for first years?");
        await expect(waiting(page)).toHaveCount(1);
        await textBox(page).fill("Or for exchange students?");
        answer.gate!.open();
        await expect(textBox(page)).toHaveValue("Is there anything for first years?\nOr for exchange students?");
        await expect(waiting(page)).toHaveCount(0);
        await expect(conversation(page).getByText("Is there anything for first years?")).toHaveCount(0);
        const toast = page.locator("[data-sonner-toast]");
        await expect(toast).toHaveText(answer.refusal!);
        await expect(sendButton(page)).toBeEnabled();
        await settle(page);
        // The toast leaves the words that came back in sight.
        const [toastBox, panelBox] = [(await toast.boundingBox())!, (await panel(page).boundingBox())!];
        expect(toastBox.y + toastBox.height).toBeLessThan(panelBox.y);
        await picture(page, "failed");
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

    test("the cards open their event and role", async ({ page, next }) => {
      await previewing(page);
      const messageAnswer: MessageAnswer = {
        reply: "One club wants a photographer, and there is one event you may like.",
        events: EVENTS.slice(0, 1),
        positions: [POSITIONS[2]!],
      };
      await installMocks(page, next, openGates(), () => false, { messageAnswer });
      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      await settle(page);
      await say(page, "Can I take pictures for a club?");
      await expect(conversation(page).getByRole("link")).toHaveCount(2);
      await expect(conversation(page).getByText(POSITIONS[2]!.club_name, { exact: true })).toBeVisible();
      await settle(page);
      await picture(page, "role");

      await conversation(page).getByRole("link", { name: "Photographer" }).press("Enter");
      await page.waitForURL(`${BASE}/positions`);
      await expect(page.locator("[data-search-input]:visible")).toHaveValue("Photographer");
      // On a phone the panel would cover the page it opened.
      await expect(panel(page)).toHaveCount(name === "mobile" ? 0 : 1);

      if (name === "mobile") await bubble(page).click();
      await conversation(page).getByRole("link", { name: EVENTS[0]!.title }).click();
      await page.waitForURL(`${BASE}/events/${EVENTS[0]!.id}`);
    });

    test("an account writes from the same box", async ({ page, next }) => {
      await asPreviewAccount(page, EXECUTIVE.email);
      await cacheSignIn(page, EXECUTIVE);
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE, messageAnswer: { canWriteBack: true } });
      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      await expect(textBox(page)).toBeVisible();

      expect(await say(page, "Hi")).toMatchObject({ body: "Hi", page_path: "/clubs" });
      await expect(conversation(page).getByText(PERSON_ANSWERS)).toBeInViewport();
      await expect(conversation(page).getByText(LEAVE_EMAIL)).toHaveCount(0);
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
