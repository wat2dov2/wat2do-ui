import { test } from "next/experimental/testmode/playwright.js";
import { expect, type Locator, type Page } from "@playwright/test";
import type { SiteMessageCards, SiteMessageList } from "../src/features/contact/lib/siteMessage";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { CLUBS, EVENTS, EXECUTIVE, Gate, POSITIONS, VIEWPORTS, asPreviewAccount, cacheSignIn, installMocks, openGates, settle, type MessageAnswer } from "./campus-fixture";

/*
 * The message bubble in the built site: where it stands, when it makes way, and
 * what it sends. Only the preview account has it (`useQuickUi`). The pictures it
 * takes are kept with the run.
 */

const BASE = "http://127.0.0.1:3000";
const SCREENS = { mobile: VIEWPORTS.mobile, desktop: { width: 1280, height: 800 } };
/** How sharp their pictures of the cards are: as on a real phone and laptop. */
const SHARPNESS = { mobile: 3, desktop: 2 };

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
const HELD = "I'm still on your last message. Send this right after.";
const HELP_TITLE = "People who can help now";
/** The message itself, not the challenge its proof of work answers. */
const nextMessage = async (page: Page) => {
  const request = await page.waitForRequest(sent => sent.method() === "POST" && /\/api\/site-messages/.test(sent.url()));
  return request.postDataJSON() as Record<string, unknown>;
};
/** What the visitor thinks of an answer, as it is sent. */
const nextRating = async (page: Page) => {
  const request = await page.waitForRequest(sent => sent.method() === "PUT" && /\/api\/site-messages\/[0-9a-f-]{36}\/rating$/.test(sent.url()));
  return request.postDataJSON() as Record<string, unknown>;
};
const picture = (page: Page, name: string) => page.screenshot({ path: test.info().outputPath(`${name}.png`) });
const card = (page: Page, name: string | RegExp) => conversation(page).getByRole("link", { name });

/** A list, narrowed by `filters`. */
const list = (filters: Partial<SiteMessageList>): SiteMessageList => ({
  in: "events", words: "", from: "", to: "", past: false, free_food: false, free_only: false, kind: "any", role_type: "any", show: "all", hosts: "any", ...filters,
});
/** The events that have free food, more of them than an answer shows. */
const FREE_FOOD = [1, 5, 9, 13, 17];
const LONG_CLUB = "Society of Undergraduate Engineers and Computer Scientists for Autonomous Underwater Robotics";
const ROBOTICS: SiteMessageCards["clubs"] = [
  { club: { ...CLUBS[6]!, verified: false }, next_event: { title: "Open Lab Night", dtstart_utc: EVENTS[0]!.occurrences[0]!.dtstart_utc } },
  { club: { ...CLUBS[7]!, club_name: LONG_CLUB, categories: [], logo_url: null, verified: false }, next_event: null },
] as SiteMessageCards["clubs"];

/**
 * One answer for every kind of card. The words are ones Minnie gave, but for the
 * three about `ROBOTICS` and `EVENTS`, whose listings are made up.
 */
const ANSWERS: { name: string; question: string; answer: MessageAnswer }[] = [
  {
    name: "map", question: "Where can I view the map?",
    answer: {
      reply: "You can see the map view on the events page. It shows events on campus and beyond it.",
      cards: { places: ["map"], questions: ["What's on near me today?", "Any trips this weekend?"] },
    },
  },
  {
    name: "clubs", question: "Any robotics clubs?",
    answer: { reply: "Two of them. The robotics team has an open lab night tomorrow.", cards: { clubs: ROBOTICS, lists: [list({ in: "clubs" })] } },
  },
  {
    name: "see-all", question: "Free food tomorrow?",
    answer: {
      reply: "Plenty. These two have pizza.",
      events: [EVENTS[0]!, EVENTS[4]!],
      cards: { lists: [list({ free_food: true })], questions: ["Which ones are free to get in?"] },
    },
  },
  {
    name: "noted", question: "we're running a bake sale next friday at 12pm in the student centre",
    answer: {
      reply: "Thanks! I couldn't find your bake sale on Wat2Do yet, so I've noted it for next Friday at 12pm in the student centre, and the team will check it.",
      cards: { noted: { name: "bake sale", date: "next friday", time: "12pm", place: "student centre" } },
    },
  },
  {
    name: "how-to-claim", question: "I run the robotics team. How do I manage our page?",
    answer: { reply: "Claim it, and the page is yours to edit.", cards: { clubs: ROBOTICS.slice(0, 1), places: ["how_to_claim_club"] } },
  },
  {
    name: "how-to-add", question: "how do i add an event",
    answer: {
      reply: "Press \"Add event\" and upload a picture of the poster, which it can read to fill in the details. No poster? Just tell me the name, date, start time and place here. It's free, and a person checks it before it shows.",
      cards: { places: ["how_to_add_event"], questions: ["How do I claim my club's page?"] },
    },
  },
  {
    name: "how-to-remind", question: "can you email me before an event starts",
    answer: {
      reply: "Yes: sign in, then press Going on an event, and you'll get an email about an hour before it starts, plus another if it changes.",
      cards: { places: ["how_to_get_reminders"], questions: ["How do I turn emails off?"] },
    },
  },
  {
    name: "how-to-tickets", question: "do you do qr code check in at the door?",
    answer: {
      reply: "Yes! Clubs that have claimed their page on Wat2Do can give out free QR tickets and scan them at the door.",
      cards: { places: ["how_to_give_tickets"], questions: ["How do I claim my club?"] },
    },
  },
  {
    name: "pages", question: "do you have a tiktok?",
    answer: {
      reply: "I don't know of a Wat2Do TikTok, so I passed your question to the team. You can find Wat2Do on Instagram at @wat2do.uwaterloo and on LinkedIn. If you'd like a reply, what's your email?",
      cards: { places: ["instagram", "linkedin"] },
    },
  },
  {
    name: "language", question: "can i use this site in chinese",
    answer: { reply: "Yes, you can: pick Chinese in the language menu. The menu also has Cantonese.", cards: { places: ["language"] } },
  },
];
/** The places that are a plain row, more of them than one answer shows. */
const ROWS: SiteMessageCards["places"] = [
  "calendar", "add_event", "add_club", "add_role", "sign_in", "saved", "email_settings", "tickets",
  "schools", "about", "data_policy", "nominate_business", "posters", "instagram", "linkedin",
];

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

for (const name of ["mobile", "desktop"] as const) {
  const viewport = SCREENS[name];
  const touch = name === "mobile";
  for (const theme of ["dark", "light"] as const) {
    test.describe(`an answer is copied and rated (${name}, ${theme})`, () => {
      // A phone as it is, so that what a finger can press is measured, and pictures that show an icon's lines.
      test.use({ viewport, hasTouch: touch, isMobile: touch, deviceScaleFactor: SHARPNESS[name], permissions: ["clipboard-read", "clipboard-write"] });

      const action = (page: Page, label: string) => conversation(page).getByRole("button", { name: label, exact: true });
      const press = (button: Locator) => (touch ? button.tap() : button.click());
      /** Sends `body` with the send button, as a phone does, and waits for its answer. */
      async function ask(page: Page, body: string, answer: string) {
        const sending = nextMessage(page);
        await textBox(page).fill(body);
        await press(sendButton(page));
        const sent = await sending;
        await expect(conversation(page).getByText(answer)).toBeVisible();
        await settle(page);
        return sent;
      }

      test.beforeEach(async ({ page }) => {
        await previewing(page);
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      });

      test("the buttons come with Minnie's finished answer, and copy it with its cards", async ({ page, next }) => {
        test.slow();
        const answer: MessageAnswer = { reply: "Yes, every day until 10 PM.", gate: new Gate() };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await press(bubble(page));
        await settle(page);
        await expect(action(page, "Copy")).toHaveCount(0);

        await textBox(page).fill("Is the gym open late?");
        await press(sendButton(page));
        await expect(waiting(page)).toHaveCount(1);
        await settle(page);
        await expect(action(page, "Copy")).toHaveCount(0);
        const line = conversation(page).getByText("Is the gym open late?");
        const before = { panel: await panel(page).boundingBox(), line: await line.boundingBox() };
        answer.gate!.open();
        await expect(action(page, "Copy")).toBeVisible();
        await settle(page);
        expect({ panel: await panel(page).boundingBox(), line: await line.boundingBox() }, "nothing moved").toEqual(before);
        await picture(page, "actions-plain");

        // A finger has 44px for each, and none of them reaches into the next one.
        const boxes = await Promise.all(["Copy", "Good response", "Bad response"].map(async label => (await action(page, label).boundingBox())!));
        expect(new Set(boxes.map(box => Math.round(box.y))).size).toBe(1);
        const apart = boxes[1]!.x - boxes[0]!.x;
        expect(boxes[2]!.x - boxes[1]!.x).toBeCloseTo(apart);
        if (touch) expect(apart).toBeGreaterThanOrEqual(44);
        // The first icon stands under the first letter.
        const words = (await conversation(page).getByText(answer.reply!).boundingBox())!;
        expect((await action(page, "Copy").locator("svg").first().boundingBox())!.x).toBeCloseTo(words.x, 0);

        if (!touch) {
          await action(page, "Good response").hover();
          await expect(page.getByRole("tooltip")).toHaveText("Good response");
          await settle(page);
          await picture(page, "actions-label");
        }

        Object.assign(answer, { reply: "Two for you tomorrow.", events: EVENTS.slice(0, 2), gate: undefined });
        await ask(page, "What's on tomorrow?", answer.reply!);
        await expect(action(page, "Copy")).toHaveCount(2);
        await picture(page, "actions-cards");
        await press(action(page, "Copy").last());
        await expect(action(page, "Copied")).toBeVisible();
        await settle(page);
        await picture(page, "actions-copied");
        const [reply, blank, ...cards] = (await page.evaluate(() => navigator.clipboard.readText())).split("\n");
        expect([reply, blank]).toEqual([answer.reply, ""]);
        expect(cards).toHaveLength(2);
        for (const [index, event] of EVENTS.slice(0, 2).entries()) {
          expect(cards[index]).toMatch(/ · \w{3}, \w{3} \d+ · /);
          expect(cards[index]!.startsWith(`${event.title} · `)).toBe(true);
          expect(cards[index]!.endsWith(` · https://uwaterloo.wat2do.io/events/${event.id}`)).toBe(true);
        }
        await expect(action(page, "Copied")).toHaveCount(0);

        // A person answers this one: there is nothing to copy or rate.
        Object.assign(answer, { reply: undefined, events: [] });
        await ask(page, "Can I speak to somebody?", PERSON_ANSWERS);
        await expect(action(page, "Copy")).toHaveCount(2);
        await expect(action(page, "Good response")).toHaveCount(2);
      });

      test("a thumb stays pressed until it is taken back", async ({ page, next }) => {
        const answer: MessageAnswer = { reply: "Two for you tomorrow.", events: EVENTS.slice(0, 2) };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await press(bubble(page));
        await settle(page);
        const { conversation_id } = await ask(page, "What's on tomorrow?", answer.reply!);
        const [good, bad] = [action(page, "Good response"), action(page, "Bad response")];
        // Two cards leave it under the edge of the conversation.
        await good.scrollIntoViewIfNeeded();
        const rest = await good.boundingBox();

        for (const [pressed, rating] of [[good, "good"], [bad, "bad"], [bad, null], [good, "good"]] as const) {
          const sending = nextRating(page);
          await press(pressed);
          expect(await sending).toEqual({ conversation_id, rating });
          await expect(good).toHaveAttribute("aria-pressed", String(rating === "good"));
          await expect(bad).toHaveAttribute("aria-pressed", String(rating === "bad"));
          await settle(page);
          if (rating === "bad") await picture(page, "actions-bad");
        }
        expect(await good.boundingBox(), "nothing moved").toEqual(rest);
        // Without the pointer on it, as it stays.
        await page.mouse.move(0, 0);
        await settle(page);
        await picture(page, "actions-good");

        await press(panel(page).getByRole("button", { name: "Close" }));
        await expect(panel(page)).toHaveCount(0);
        await press(bubble(page));
        await expect(good).toHaveAttribute("aria-pressed", "true");

        // It shows at once, and goes back if it could not be kept.
        Object.assign(answer, { gate: new Gate(), ratingRefused: true });
        await press(bad);
        await expect(bad).toHaveAttribute("aria-pressed", "true");
        answer.gate!.open();
        await expect(page.locator("[data-sonner-toast]")).toHaveText("Couldn't save your rating. Please try again.");
        await expect(good).toHaveAttribute("aria-pressed", "true");
        await expect(bad).toHaveAttribute("aria-pressed", "false");
      });
    });

    test.describe(`message bubble (${name}, ${theme})`, () => {
      test.use({ viewport });

      test.beforeEach(async ({ page }) => {
        await previewing(page);
        await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
      });

      test("a visitor sends a message and closes the panel by keyboard", async ({ page, next }) => {
        await installMocks(page, next, openGates(), () => false, { freeFood: FREE_FOOD });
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

        await expect(conversation(page).getByText(/^Hi, I'm Minnie!.* I'm an AI, and the team reads along\.$/)).toBeVisible();
        await expect(conversation(page).getByRole("button")).toHaveText([
          "What's on this week?", "Any free food this week?", "Where's the map?", "Which clubs are looking for people?",
        ]);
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
        await expect(panel(page).getByText(HELD)).toHaveCount(0);
        await textBox(page).press("Enter");
        await expect(panel(page).getByText(HELD)).toBeVisible();
        await expect(textBox(page)).toHaveValue("And on Friday?");
        await expect(line).toHaveCount(1);
        await settle(page);
        await picture(page, "waiting");
        const before = { panel: await panel(page).boundingBox(), line: await line.boundingBox() };

        answer.gate!.open();
        await expect(conversation(page).getByText(answer.reply!)).toBeInViewport();
        await expect(waiting(page)).toHaveCount(0);
        await expect(panel(page).getByText(HELD)).toHaveCount(0);
        await expect(textBox(page)).toHaveValue("And on Friday?");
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

      test.describe("up close", () => {
        test.use({ deviceScaleFactor: SHARPNESS[name] });

        test("what an answer names comes as a card", async ({ page, next }) => {
          test.slow();
          const messageAnswer: MessageAnswer = {};
          await installMocks(page, next, openGates(), () => false, { messageAnswer, freeFood: FREE_FOOD });
          await page.goto(`${BASE}/events`);
          await bubble(page).click();
          await settle(page);
          await picture(page, "card-first-questions");
          for (const { name, question, answer } of ANSWERS) {
            Object.assign(messageAnswer, { events: [], cards: {} }, answer, { gate: new Gate() });
            // The first one is a tapped question.
            if (name === "map") await conversation(page).getByRole("button", { name: "Where's the map?" }).click();
            else await say(page, question);
            await expect(waiting(page)).toHaveCount(1);
            // On a phone, its keyboard would cover the answer.
            if (name === "map" && viewport === SCREENS.desktop) await expect(textBox(page)).toBeFocused();
            // No card is under the mouse in its picture.
            await page.mouse.move(0, 0);
            await settle(page);
            const line = conversation(page).getByText(name === "map" ? "Where's the map?" : question, { exact: true });
            const before = { panel: await panel(page).boundingBox(), line: await line.boundingBox() };
            messageAnswer.gate!.open();
            await expect(conversation(page).getByText(answer.reply!)).toBeVisible();
            if (name === "map") await expect(conversation(page).locator("[data-slot=campus-picture][data-ready]")).toBeVisible();
            if (name === "clubs") await expect(card(page, "Show all (140)")).toBeVisible();
            if (name === "see-all") await expect(card(page, `Show all (${FREE_FOOD.length})`)).toBeVisible();
            await settle(page);
            expect({ panel: await panel(page).boundingBox(), line: await line.boundingBox() }, `${name}: nothing moved`).toEqual(before);
            expect(await conversation(page).evaluate(log => log.scrollWidth - log.clientWidth), `${name}: nothing runs off its side`).toBe(0);
            if (name === "how-to-add" && viewport === SCREENS.mobile) {
              expect((await card(page, "Add event").boundingBox())!.height, "a fingertip tall").toBeGreaterThanOrEqual(44);
            }
            await picture(page, `card-${name}`);
            const below = await conversation(page).evaluate(log => log.scrollHeight - log.clientHeight - log.scrollTop);
            if (below > 8) {
              await conversation(page).evaluate(log => log.scrollTo({ top: log.scrollHeight }));
              await picture(page, `card-${name}-end`);
            }
          }
          // Only the newest answer offers questions, and the first ones are gone.
          await expect(conversation(page).getByRole("button", { name: "How do I claim my club's page?" })).toHaveCount(0);
          await expect(conversation(page).getByRole("button", { name: "Any free food this week?" })).toHaveCount(0);
        });

        test("every place has its row", async ({ page, next }) => {
          await installMocks(page, next, openGates(), () => false, { messageAnswer: { reply: "Here.", cards: { places: ROWS } } });
          await page.goto(`${BASE}/clubs`);
          await bubble(page).click();
          await say(page, "Where do I go?");
          await expect(conversation(page).getByRole("link")).toHaveCount(ROWS.length);
          await settle(page);
          for (const [index, row] of ["Calendar", "Notification Preferences", "Nominate a local business"].entries()) {
            await card(page, row).evaluate(link => link.closest("[data-slot=item]")!.scrollIntoView({ block: "start" }));
            await settle(page);
            await picture(page, `card-rows-${index}`);
          }
        });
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

        // As an API that is older than the page sends it: without `cards`.
        await tell({ type: "answer", reply: "Six of them!", events: [], positions: [], can_write_back: true });
        const reply = conversation(page).getByText("Six of them!");
        await expect(reply).toBeVisible();
        await expect(waiting(page)).toHaveCount(0);
        await settle(page);
        await expect(line).toHaveCSS("opacity", "0");
        expect((await reply.boundingBox())!.y).toBe(places[0]!.y);
      });

      test("a message that did not go out is in the box again, with why", async ({ page, next }) => {
        test.slow();
        const answer: MessageAnswer = { reply: "Yes, lots!", refusals: [{ status: 502 }], gate: new Gate() };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        const why = panel(page).getByRole("alert");
        const question = "Is there anything for first years?";

        await say(page, question);
        await expect(waiting(page)).toHaveCount(1);
        await textBox(page).fill("Or for exchange students?");
        answer.gate!.open();
        await expect(why).toHaveText("We can't be reached right now, so this didn't go out. It's back in the box: try again in a minute.");
        await expect(textBox(page)).toHaveValue(`${question}\nOr for exchange students?`);
        await expect(waiting(page)).toHaveCount(0);
        await expect(conversation(page).getByText(question)).toHaveCount(0);
        await expect(sendButton(page)).toBeEnabled();
        await settle(page);
        await picture(page, "unsent-unreachable");

        // A proof that ran out is made again without a word; one that is refused again is not.
        answer.refusals = [{ status: 400 }, { status: 400 }];
        await say(page, question);
        await expect(why).toHaveText("That didn't go out. It's back in the box: please send it again.");
        answer.refusals = [{ status: 429, headers: { "Retry-After": "240" } }];
        await say(page, question);
        await expect(why).toHaveText("Too many messages are coming from your network, so this one didn't go out. It's back in the box: send it again in 4 minutes.");
        await settle(page);
        await picture(page, "unsent-flood");

        await page.context().setOffline(true);
        // A mocked API would answer without a network too.
        const challenges = "**/api/site-messages/challenge";
        await page.route(challenges, route => route.abort("internetdisconnected"));
        await textBox(page).press("Enter");
        await expect(why).toHaveText("You're offline, so this didn't go out. It's back in the box: send it once you're connected.");
        await expect(textBox(page)).toHaveValue(question);
        await settle(page);
        await picture(page, "unsent-offline");
        await page.context().setOffline(false);
        await page.unroute(challenges);

        answer.refusals = [{ status: 400 }];
        await say(page, question);
        await expect(conversation(page).getByText(answer.reply!)).toBeVisible();
        await expect(conversation(page).getByText(question)).toHaveCount(1);
        await expect(why).toHaveCount(0);
        await expect(page.locator("[data-sonner-toast]")).toHaveCount(0);
      });

      test("a message nobody answers says why, and what to do", async ({ page, next }) => {
        test.slow();
        const answer: MessageAnswer = {};
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        const askAgain = conversation(page).getByRole("button", { name: "Ask again" });
        // `emails` counts how often an email was asked for by then.
        for (const { name: reason, words, emails, more } of [
          {
            name: "person_limit", words: "I can answer 10 messages every 10 minutes. Ask me again in 4 minutes.", emails: 0,
            more: { unanswered: { type: "person_limit", seconds: 200 } },
          },
          {
            name: "network_limit", words: "A lot of messages are coming from your network. Ask me again in 9 minutes, or sign in and ask right away.", emails: 0,
            more: { unanswered: { type: "network_limit", seconds: 500 }, cards: { places: ["sign_in"] } },
          },
          {
            name: "day_limit", words: "I've answered all I can for today. I'm back in 5 hours, and a person will read your message.", emails: 1,
            more: { unanswered: { type: "day_limit", seconds: 17_000 } },
          },
          {
            name: "month_limit", words: "I can't answer right now, but a person will read your message.", emails: 2,
            more: { unanswered: { type: "month_limit", seconds: null } },
          },
          {
            name: "refused", words: "I can't help with that one, but a person will read your message.", emails: 2,
            more: { unanswered: { type: "refused", seconds: null } },
          },
        ] satisfies { name: string; words: string; emails: number; more: MessageAnswer }[]) {
          Object.assign(answer, { unanswered: null, cards: {} }, more);
          await say(page, `What's on? (${reason})`);
          await expect(conversation(page).getByText(words)).toBeInViewport();
          await expect(conversation(page).getByText(LEAVE_EMAIL)).toHaveCount(emails);
          if (reason === "network_limit") await expect(card(page, "Sign in")).toHaveAttribute("href", "/login?returnTo=%2Fevents");
          await expect(askAgain).toHaveCount(0);
          await settle(page);
          await picture(page, `no-answer-${reason}`);
        }

        // These two can go better at once: a tap sends the same words, once.
        for (const [reason, words, more] of [
          ["failed", "Sorry, I couldn't answer that just now. Ask me again, and a person will read it too.", { unanswered: { type: "failed", seconds: null }, lost: false }],
          ["lost", "The connection dropped before my answer got to you. We have your message, and you can ask me again.", { lost: true }],
        ] as const) {
          Object.assign(answer, { unanswered: null, cards: {}, reply: undefined }, more);
          const body = `Any chess? (${reason})`;
          await say(page, body);
          await expect(conversation(page).getByText(words)).toBeInViewport();
          await settle(page);
          await picture(page, `no-answer-${reason}`);
          Object.assign(answer, { lost: false, unanswered: null, reply: `Chess on Friday, after it ${reason}.` });
          const sending = nextMessage(page);
          await askAgain.click();
          expect(await sending).toMatchObject({ body });
          await expect(conversation(page).getByText(answer.reply!)).toBeVisible();
          await expect(conversation(page).getByText(body)).toHaveCount(2);
          // Only the newest message can be asked again.
          await expect(askAgain).toHaveCount(0);
        }
      });

      test("a card of help comes first, whether Minnie answers or not", async ({ page, next }) => {
        test.slow();
        const counselling = { name: "Counselling Services", number: "519-888-4567, ext. 32655", dial: "+15198884567,32655", email: null };
        const answer: MessageAnswer = {
          reply: "I'm really glad you told me. Please call or text 9-8-8 now: someone is there day and night. If you're in danger this minute, call 911.",
          cards: { places: ["help_now"], help: { country: "CA", office: counselling } },
        };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        const help = conversation(page).getByRole("group", { name: HELP_TITLE });
        const hrefs = (group: Locator) => group.getByRole("link").evaluateAll(links => links.map(link => link.getAttribute("href")));
        const seen = async (shown: string) => {
          await settle(page);
          expect(await conversation(page).evaluate(log => log.scrollWidth - log.clientWidth), `${shown}: nothing runs off its side`).toBe(0);
          await picture(page, `help-${shown}`);
          await conversation(page).evaluate(log => log.scrollTo({ top: log.scrollHeight }));
          await picture(page, `help-${shown}-end`);
        };

        await say(page, "i don't want to be here anymore");
        await expect(help).toBeVisible();
        expect(await hrefs(help)).toEqual(["tel:988", "sms:988", "tel:911", "tel:+15198884567,32655"]);
        // A laptop cannot call: every number is there to read.
        for (const number of ["Call 988", "Text 988", "Call 911", counselling.number]) await expect(help.getByText(number)).toBeVisible();
        await expect(help.getByRole("link", { name: `Call ${counselling.name}` })).toBeVisible();
        for (const link of await help.getByRole("link").all()) {
          if (name === "mobile") expect((await link.boundingBox())!.height, "a fingertip tall").toBeGreaterThanOrEqual(44);
        }
        await seen("now");

        // The same card again is only who to call first.
        await say(page, "it's all too much");
        await expect(help).toHaveCount(2);
        expect(await hrefs(help.last())).toEqual(["tel:988", "sms:988"]);
        await expect(conversation(page).getByText(HELP_TITLE)).toHaveCount(1);
        await seen("again");

        Object.assign(answer, {
          reply: "Get somewhere with other people if you can, and call 911 now.",
          cards: { places: ["help_911"], help: { country: "CA", office: { name: "Special Constable Service", number: "519-888-4911", dial: "+15198884911", email: null } } },
        });
        await say(page, "someone is following me");
        await expect(help).toHaveCount(3);
        expect(await hrefs(help.last())).toEqual(["tel:911", "tel:+15198884911", "tel:988", "sms:988"]);
        await seen("911");

        Object.assign(answer, {
          reply: "I'm so sorry that happened to you. It's not your fault, and you decide what happens next.",
          cards: { places: ["help_assault"], help: { country: "US", office: { name: "Sexual Misconduct Response and Prevention", number: "212-555-0100", dial: "+12125550100", email: null } } },
        });
        await say(page, "i was assaulted at a party");
        await expect(help).toHaveCount(4);
        expect(await hrefs(help.last())).toEqual(["tel:911", "tel:+12125550100", "tel:+18006564673", "tel:988", "sms:988"]);
        await expect(help.last().getByText("988 Suicide & Crisis Lifeline")).toHaveCount(1);
        await seen("assault-us");
      });

      test("who needs help is not told to wait when there is no answer", async ({ page, next }) => {
        const answer: MessageAnswer = {
          unanswered: { type: "day_limit", seconds: 17_000 },
          cards: { places: ["help_now"], help: { country: "CA", office: null } },
        };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        await say(page, "i want to kill myself");
        await expect(conversation(page).getByText("Please don't wait for an answer here. These people can talk to you now.")).toBeInViewport();
        await expect(conversation(page).getByRole("group", { name: HELP_TITLE })).toBeVisible();
        await expect(conversation(page).getByText(LEAVE_EMAIL)).toHaveCount(0);
        await expect(conversation(page).getByText("answered all I can")).toHaveCount(0);
        await settle(page);
        await picture(page, "help-unanswered");

        // The same when the connection breaks: the card came before the answer.
        Object.assign(answer, { lost: true });
        await say(page, "please help me");
        await expect(conversation(page).getByRole("group", { name: HELP_TITLE })).toHaveCount(2);
        await expect(conversation(page).getByRole("button", { name: "Ask again" })).toHaveCount(0);
      });

      test("the box counts down a long message, and holds no more than it can send", async ({ page, next }) => {
        const answer: MessageAnswer = { reply: "Noted.", refusals: [{ status: 502 }], gate: new Gate() };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        const full = panel(page).getByText("That's the most one message can hold. Send the rest in a second one.");
        const words = (length: number) => "Chairs please. ".repeat(80).slice(0, length - 1) + ".";
        await textBox(page).fill(words(899));
        await expect(panel(page).getByText("/ 1,000")).toHaveCount(0);
        await textBox(page).fill(words(940));
        await expect(panel(page).getByText("940 / 1,000")).toBeVisible();
        await expect(full).toHaveCount(0);
        await settle(page);
        await picture(page, "long-940");
        // Pasted, as the box itself stops what is typed.
        await textBox(page).fill("");
        await textBox(page).focus();
        await page.evaluate(text => document.execCommand("insertText", false, text), words(1200));
        await expect(panel(page).getByText("1,000 / 1,000")).toBeVisible();
        await expect(full).toBeVisible();
        await expect(sendButton(page)).toBeEnabled();
        await settle(page);
        await picture(page, "long-full");

        // One that comes back in front of a new draft is more than the API takes.
        await sendButton(page).click();
        await textBox(page).fill("And tables.");
        answer.gate!.open();
        await expect(panel(page).getByRole("alert")).toBeVisible();
        await expect(panel(page).getByText("1,012 / 1,000")).toBeVisible();
        await expect(sendButton(page)).toBeDisabled();
        await textBox(page).fill("Chairs, please.");
        await expect(sendButton(page)).toBeEnabled();
      });

      test("an answer that comes while the chat is closed puts a dot on the bubble", async ({ page, next }) => {
        const answer: MessageAnswer = { reply: "Here you go.", gate: new Gate() };
        await installMocks(page, next, openGates(), () => false, { messageAnswer: answer });
        await page.goto(`${BASE}/events`);
        await bubble(page).click();
        await settle(page);
        await say(page, "What's on?");
        await panel(page).getByRole("button", { name: "Close" }).click();
        await expect(panel(page)).toHaveCount(0);
        await expect(bubble(page)).toBeVisible();
        answer.gate!.open();
        const marked = page.getByRole("button", { name: "Ask Minnie, new answer" });
        await expect(marked).toBeVisible();
        await settle(page);
        await picture(page, "new-answer");
        await marked.click();
        await expect(conversation(page).getByText(answer.reply!)).toBeInViewport();
        await page.keyboard.press("Escape");
        await expect(bubble(page)).toBeVisible();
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
      await expect(bubble(page)).toBeHidden();
    });

    test("the map card opens the map, and the conversation is there after it", async ({ page, next }) => {
      await previewing(page);
      const messageAnswer: MessageAnswer = { ...ANSWERS[0]!.answer };
      await installMocks(page, next, openGates(), () => false, { messageAnswer });
      // The view kept from an earlier visit gives way to the card's.
      await page.goto(`${BASE}/events`);
      const view = page.getByRole("combobox", { name: "Event view" });
      await view.click();
      await page.getByRole("option", { name: "Calendar", exact: true }).click();
      await expect(view).toHaveText("Calendar");

      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      await say(page, "Where is the map?");
      await card(page, "3D campus map").click();
      await page.waitForURL(`${BASE}/events`);
      await expect(view).toHaveText("Map");
      // Past the featured rows, which stay a scroll up.
      await expect(view).toBeInViewport();
      await expect(panel(page)).toHaveCount(0);
      await settle(page);
      await picture(page, "map-opened");
      await expect(bubble(page)).toBeHidden();
      await view.click();
      await page.getByRole("option", { name: "Grid", exact: true }).click();
      await bubble(page).click();
      await expect(conversation(page).getByText(messageAnswer.reply!)).toBeVisible();
    });

    test("a list opens with the filters and the number its card gives", async ({ page, next }) => {
      await previewing(page);
      const messageAnswer: MessageAnswer = { ...ANSWERS[2]!.answer };
      await installMocks(page, next, openGates(), () => false, { messageAnswer, freeFood: FREE_FOOD });
      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      for (const [index, [filters, path, results]] of ([
        [{ free_food: true }, "/events", "events found"],
        [{ words: "chess" }, "/events", "events found"],
        [{ in: "clubs", words: "robotics" }, "/clubs", "clubs found"],
        [{ in: "roles", words: "photographer", role_type: "volunteer" }, "/positions", "positions found"],
      ] as const).entries()) {
        messageAnswer.events = [];
        messageAnswer.cards = { lists: [list(filters)] };
        await say(page, "Show me");
        // The earlier answers keep theirs.
        const row = card(page, /^Show all \(\d+\)$/).nth(index);
        const count = /\d+/.exec(await row.innerText())![0];
        await row.click();
        await page.waitForURL(`${BASE}${path}`);
        await expect(page.getByRole("list", { name: `${count} ${results}`, includeHidden: true }).first()).toBeInViewport();
        if ("words" in filters) await expect(page.locator("[data-search-input]:visible")).toHaveValue(filters.words);
        if (name === "desktop") continue;
        // On a phone the chat gives way to the page it opened.
        await expect(panel(page)).toHaveCount(0);
        await picture(page, `list-${index}`);
        await bubble(page).click();
      }
      await settle(page);
      await picture(page, "list-opened");
    });

    test("a message carries the rows the page shows, and their card opens the featured one", async ({ page, next }) => {
      await previewing(page);
      const messageAnswer: MessageAnswer = {
        reply: "These are in the Featured row right now.", cards: { lists: [list({ show: "featured" })] },
      };
      await installMocks(page, next, openGates(), () => false, { messageAnswer });
      await page.goto(`${BASE}/events`);
      const featuredCards = page.locator("[data-slot=featured-event-card]");
      await expect(featuredCards.first()).toBeVisible();
      const titles = await featuredCards.getByRole("button").evaluateAll(cards => cards.map(event => event.getAttribute("aria-label")));
      const fresh = await page.locator("[data-slot=event-highlights] [data-event-id]")
        .evaluateAll(cards => cards.map(event => Number(event.getAttribute("data-event-id"))));
      await bubble(page).click();
      const sent = await say(page, "What's featured?");
      const featured = sent.featured_event_ids as number[];
      expect(featured.map(id => EVENTS.find(event => event.id === id)!.title)).toEqual(titles);
      expect(sent.new_event_ids).toEqual(fresh);

      // From further down the page, its card goes back up to the row.
      const row = card(page, `Show all (${featured.length})`);
      await expect(row).toBeVisible();
      await settle(page);
      await picture(page, "featured-card");
      await page.locator(".main-content-grid").evaluate(scroller => scroller.scrollTo({ top: 1200 }));
      await expect(featuredCards.first()).not.toBeInViewport();
      await row.click();
      await expect(featuredCards.first()).toBeInViewport();
      await settle(page);
      await picture(page, "featured-row-opened");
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

    test("the chat goes on when its visitor signs in, and ends when they sign out", async ({ page, next }) => {
      await asPreviewAccount(page, EXECUTIVE.email);
      await cacheSignIn(page, EXECUTIVE);
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE, messageAnswer: { reply: "Hello!" } });
      await page.goto(`${BASE}/clubs`);
      await bubble(page).click();
      const first = await say(page, "My secret plan");
      await expect(conversation(page).getByText("Hello!")).toBeVisible();
      await textBox(page).fill("And the rest of it");

      // As another tab signs out and in.
      const account = (email: string | null) => page.evaluate(([key, address]) => {
        if (address) localStorage.setItem(key, JSON.stringify(address));
        else localStorage.removeItem(key);
        window.dispatchEvent(new StorageEvent("storage"));
      }, [STORAGE_KEYS.USER_EMAIL, email] as const);
      await account(null);
      await expect(conversation(page).getByText("My secret plan")).toHaveCount(0);
      await expect(textBox(page)).toHaveValue("");

      const second = await say(page, "Hi, I'm new here");
      expect(second.conversation_id).not.toBe(first.conversation_id);
      await expect(conversation(page).getByText("Hello!")).toBeVisible();
      await account(EXECUTIVE.email);
      await expect(conversation(page).getByText("Hi, I'm new here")).toBeVisible();
      expect((await say(page, "And now?")).conversation_id).toBe(second.conversation_id);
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

test.describe("where the places lead", () => {
  test.use({ viewport: SCREENS.desktop });

  /** Opens `place`'s card from the clubs page and follows it to `address`. */
  async function follow(page: Page, place: string, link: string, address: string) {
    await page.goto(`${BASE}/clubs`);
    await bubble(page).click();
    await say(page, "Where do I go?");
    await card(page, link).click();
    await page.waitForURL(BASE + address);
    await settle(page);
    await picture(page, `opens-${place}`);
  }

  for (const [place, link, address] of [
    ["calendar", "Calendar", "/events"],
    ["add_event", "Add event", "/events/submit"],
    ["add_club", "Add club", "/clubs/new"],
    ["add_role", "Add position", "/positions/submit"],
    ["sign_in", "Sign in", "/login?returnTo=%2Fclubs"],
    // What needs an account goes by way of signing in.
    ["saved", "Profile", "/login?returnTo=%2Fprofile"],
    ["tickets", "My tickets", "/login?returnTo=%2Ftickets"],
    ["about", "About", "/about"],
    ["data_policy", "Data Policy", "/data-policy"],
    ["nominate_business", "Nominate a local business", "/support-local"],
    ["posters", "Earn with posters", "/promote"],
    ["how_to_add_event", "Add event", "/events/submit"],
    ["how_to_claim_club", "Find your club", "/clubs"],
    ["how_to_get_reminders", "Sign in", "/login?returnTo=%2Fclubs"],
  ] as const) {
    test(`${place}, signed out`, async ({ page, next }) => {
      await previewing(page);
      await installMocks(page, next, openGates(), () => false, { messageAnswer: { reply: "Here.", cards: { places: [place] } } });
      await follow(page, place, link, address);
      if (place === "calendar") {
        const view = page.getByRole("combobox", { name: "Event view" });
        await expect(view).toHaveText("Calendar");
        await expect(view).toBeInViewport();
      }
    });
  }

  for (const [place, link, address] of [
    ["saved", "Profile", "/profile"],
    ["email_settings", "Notification Preferences", "/profile?tab=notifications"],
    ["tickets", "My tickets", "/tickets"],
    ["how_to_claim_club", "Claim club", "/clubs/7?claim=1"],
    ["how_to_get_reminders", "Browse events", "/events"],
    ["how_to_give_tickets", "Club Panel", "/club-panel"],
  ] as const) {
    test(`${place}, signed in`, async ({ page, next }) => {
      await asPreviewAccount(page, EXECUTIVE.email);
      await cacheSignIn(page, EXECUTIVE);
      const clubs = place === "how_to_claim_club" ? ROBOTICS.slice(0, 1) : [];
      await installMocks(page, next, openGates(), () => false, { visitor: EXECUTIVE, messageAnswer: { reply: "Here.", cards: { clubs, places: [place] } } });
      await follow(page, `${place}-signed-in`, link, address);
      if (place === "how_to_claim_club") await expect(page.getByRole("dialog", { name: "Claim owner or executive access" })).toBeVisible();
    });
  }

  test("pages that are not ours open apart, and the language changes in place", async ({ page, next }) => {
    await previewing(page);
    const messageAnswer: MessageAnswer = { reply: "Here.", cards: { places: ["instagram", "linkedin"] } };
    await installMocks(page, next, openGates(), () => false, { messageAnswer });
    await page.goto(`${BASE}/clubs`);
    await bubble(page).click();
    await say(page, "Are you on Instagram?");
    for (const [link, address] of [["Instagram", "https://www.instagram.com/wat2do.uwaterloo/"], ["LinkedIn", "https://www.linkedin.com/company/wat2do/"]] as const) {
      await expect(card(page, `Wat2Do on ${link}`)).toHaveAttribute("href", address);
      await expect(card(page, `Wat2Do on ${link}`)).toHaveAttribute("target", "_blank");
    }

    messageAnswer.cards = { places: ["language"] };
    await say(page, "In French?");
    await conversation(page).getByRole("combobox").click();
    await page.getByRole("option", { name: "Français" }).click();
    await expect(page.locator("html")).toHaveAttribute("lang", "fr");
    await expect(page.getByRole("log").getByText("In French?")).toBeVisible();
  });
});

test.describe("the card of help in other languages", () => {
  test.use({ viewport: SCREENS.mobile, deviceScaleFactor: SHARPNESS.mobile });

  // The longest words of all for texting a number.
  for (const language of ["pt", "ml"]) {
    test(`its buttons fit (${language})`, async ({ page, next }) => {
      await previewing(page);
      await page.addInitScript(([key, value]) => localStorage.setItem(key, JSON.stringify(value)), [STORAGE_KEYS.LANGUAGE, language] as const);
      const cards: MessageAnswer["cards"] = { places: ["help_now"], help: { country: "CA", office: null } };
      await installMocks(page, next, openGates(), () => false, { messageAnswer: { reply: "9-8-8", cards } });
      await page.goto(`${BASE}/events`);
      await expect(page.locator("html")).toHaveAttribute("lang", language);
      await settle(page);
      await page.locator("button:has(> .lucide-message-circle)").click();
      const box = page.getByRole("dialog").getByRole("textbox");
      await box.fill("?");
      await box.press("Enter");
      const help = page.getByRole("log").getByRole("group");
      const frame = (await help.boundingBox())!;
      for (const link of await help.getByRole("link").all()) {
        const button = (await link.boundingBox())!;
        expect(button.x).toBeGreaterThanOrEqual(frame.x);
        expect(button.x + button.width).toBeLessThanOrEqual(frame.x + frame.width);
        expect(await link.evaluate(shown => shown.scrollWidth <= shown.clientWidth)).toBe(true);
      }
      await settle(page);
      await picture(page, `help-${language}`);
    });
  }
});

test.describe("the cards in Arabic", () => {
  test.use({ viewport: SCREENS.mobile, deviceScaleFactor: SHARPNESS.mobile });

  test("they read from the right, and English names keep their own way", async ({ page, next }) => {
    test.slow();
    await previewing(page);
    await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: "dark", url: BASE }]);
    await page.addInitScript(key => localStorage.setItem(key, JSON.stringify("ar")), STORAGE_KEYS.LANGUAGE);
    const messageAnswer: MessageAnswer = {};
    await installMocks(page, next, openGates(), () => false, { messageAnswer, freeFood: FREE_FOOD });
    await page.goto(`${BASE}/events`);
    await expect(page.locator("html")).toHaveAttribute("dir", "rtl");
    await settle(page);
    await page.locator("button:has(> .lucide-message-circle)").click();
    await settle(page);
    await picture(page, "arabic-panel");
    const office = { name: "Counselling Services", number: "519-888-4567, ext. 32655", dial: "+15198884567,32655", email: null };
    const urgent: (typeof ANSWERS)[number] = {
      name: "help", question: "i don't want to be here anymore",
      answer: { reply: "Please call or text 9-8-8 now.", cards: { places: ["help_now"], help: { country: "CA", office } } },
    };
    for (const { name, question, answer } of [...ANSWERS, urgent]) {
      Object.assign(messageAnswer, { events: [], cards: {} }, answer);
      const box = page.getByRole("dialog").getByRole("textbox");
      await box.fill(question);
      await box.press("Enter");
      await expect(page.getByRole("log").getByText(answer.reply!)).toBeVisible();
      await settle(page);
      await picture(page, `arabic-${name}`);
    }
  });
});
