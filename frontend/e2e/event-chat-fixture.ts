import { expect, test, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import english from "../src/features/event-chat/locales/en.json" with { type: "json" };
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { EVENTS, EXECUTIVE, VIEWPORTS, asPreviewAccount, cacheSignIn, installMocks, openGates, settle, type Visitor } from "./campus-fixture";
import { ChatServer } from "./event-chat-server";

/*
 * Pages with an event's chat on them, each of its own person, all of them on
 * one chat server that runs beside the test (`ChatServer`).
 */

export const words = english.eventChat;
export const BASE = "http://127.0.0.1:3000";
/** It says nothing of food or a price, which is there to ask. */
export const EVENT = EVENTS[1]!;
export const EVENT_PAGE = `${BASE}/events/${EVENT.id}`;
const MINE = "ana";
const DAY = 24 * 60;

const PHONE = { viewport: VIEWPORTS.mobile, deviceScaleFactor: 3, isMobile: true, hasTouch: true };
const LAPTOP = { viewport: { width: 1280, height: 800 } };
/** Every state is looked at on a phone and on a laptop, in both themes. */
export const LOOKS = ([["phone", PHONE], ["laptop", LAPTOP]] as const)
  .flatMap(([size, device]) => (["dark", "light"] as const).map((theme) => ({ size, device, theme })));

/** Ana, who looks at it, and the people she meets there. None of them is real. */
export function withPeople(room?: ConstructorParameters<typeof ChatServer>[0]): ChatServer {
  const server = new ChatServer(room);
  server.join(MINE, "Ana");
  server.join("ben", "Ben");
  server.join("priya", "Priya");
  server.join("omar", "عمر");
  server.join("host", "Test Club", { role: "host", photoUrl: EVENT.club_logo_url });
  return server;
}

/** What a busy event's chat looks like: a day old, with one of everything. */
export function aConversation(server: ChatServer) {
  const ago = (minutesAgo: number) => ({ minutesAgo });
  const food = server.write("ben", "Is there food?", ago(DAY + 50));
  const answer = server.write("host", "Yes! Pizza from 6, there's a vegan one too 🍕", { ...ago(DAY + 41), replyTo: food, reactions: { ben: "🎉", priya: "🎉", omar: "❤️" } });
  server.write("host", "Tickets are free: https://example.com/tickets", ago(DAY + 40));
  server.write("priya", "Anyone going alone? I don't know anybody there yet", { ...ago(95), reactions: { ben: "🙋", omar: "🙋" } });
  const alone = server.write("ben", "Me! We can meet at the front door at 5:50", ago(92));
  server.write(MINE, "I'm in too", ago(90));
  server.write(MINE, "Look for the yellow jacket", ago(90));
  server.write("omar", "هل يمكنني إحضار صديق معي؟", ago(40));
  server.write("host", "Of course, bring as many as you like", { ...ago(38), replyTo: server.written.at(-1)!.id });
  const wrong = server.write("priya", "It's in the other building right?", ago(30));
  server.remove("priya", wrong);
  server.write("priya", "🎉🎉", ago(12));
  return { food, answer, alone };
}

export const LONG_MESSAGE = [
  "Ok here is everything I know from last year, since a few people asked.",
  "Doors open a bit before the time on the poster, and the line gets long quickly. If you come by bus take the one that stops at the ring road, the other one drops you at the far side and it's a ten minute walk in the cold.",
  "You can leave your coat on the rack at the back. Bring your own water bottle, there's a tap next to the stairs. The first part is someone talking for twenty minutes, then it's open and you can walk around.",
  "Groups of two or three work best. If you come alone go to the table on the left, that's where everybody else who came alone ends up, and that's how I met most of my friends here.",
].join("\n\n");

/** The panel with the chat in it, which another page of its own can cover. */
export const panel = (page: Page) => page.locator("[role=dialog][data-chat]");
/** The chat's place on the event itself. */
export const card = (page: Page) => page.locator("[data-slot=event-chat]:visible");
export const bubble = (page: Page, text: string) => panel(page).locator("[data-slot=chat-message]").filter({ hasText: text });
export const box = (page: Page) => panel(page).getByRole("textbox", { name: new RegExp(`^(${words.compose.write}|${words.compose.ask})$`) });
export const send = (page: Page) => panel(page).getByRole("button", { name: words.compose.send, exact: true });
/** What everybody reads, in order, without names, times and lines between. */
export const said = (page: Page) => panel(page).locator("[data-slot=chat-message] p[dir=auto]");

interface Visit {
  /** Whose page it is, as the chat's server knows them. */
  as?: string;
  /** Who is signed in on the site; null is nobody. Only the preview account has chats. */
  visitor?: Visitor | null;
  isPreview?: boolean;
  theme?: "light" | "dark";
  language?: string;
}

/** Puts the site and this chat behind a page. Returns what it asks the chat's server for, which for a stranger stays nothing. */
export async function install(page: Page, next: NextFixture, address: string, { as = MINE, visitor = EXECUTIVE, isPreview = true, theme = "dark", language }: Visit = {}) {
  if (visitor) await cacheSignIn(page, visitor);
  if (visitor && isPreview) await asPreviewAccount(page, visitor.email);
  await page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);
  if (language) await page.addInitScript(([key, code]) => localStorage.setItem(key, JSON.stringify(code)), [STORAGE_KEYS.LANGUAGE, language] as const);
  await installMocks(page, next, openGates(), () => false, { visitor: visitor ?? undefined });
  const asked: string[] = [];
  await page.route(/\/api\/event-chat/, async (route) => {
    const url = new URL(route.request().url());
    asked.push(`${route.request().method()} ${url.pathname}`);
    await route.continue({ url: `${address}/${as}${url.pathname.slice("/api".length)}${url.search}` });
  });
  return asked;
}

/** A picture of the screen, kept with the run to be looked at. */
export async function picture(page: Page, name: string) {
  await settle(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** Opens the chat from the event. */
export async function openChat(page: Page) {
  await card(page).getByRole("button").last().click();
  await expect(panel(page)).toBeVisible();
  await expect(panel(page).getByRole("log")).toBeVisible();
}

/** Writes and sends one message as a person does. */
export async function say(page: Page, text: string) {
  await box(page).fill(text);
  await send(page).click();
}

/** The on-screen keyboard of a phone, which a test browser does not have: what it leaves of the window. */
export const openKeyboard = (page: Page, height: number) =>
  page.evaluate((left) => {
    const view = window.visualViewport!;
    Object.defineProperty(view, "height", { value: left, configurable: true });
    view.dispatchEvent(new Event("resize"));
  }, height);
