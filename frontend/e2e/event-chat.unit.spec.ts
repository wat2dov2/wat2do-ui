import { expect, test } from "@playwright/test";

import { chatRows } from "../src/features/event-chat/lib/chatRows";
import { chatState, unreadMessages, withPage, withJoined, withMessages, withNews, type OutgoingMessage } from "../src/features/event-chat/lib/chatState";
import { isLargeEmoji, textParts } from "../src/features/event-chat/lib/messageText";
import { openQuestions } from "../src/features/event-chat/lib/openQuestions";
import type { ApiEventChatMessage, ApiEventChatResponse } from "../src/shared/generated";
import { ChatServer } from "./event-chat-server";

/** A chat as Ana reads it, with this many messages by Ben. */
function read(count: number, readPosition = 0): { server: ChatServer; response: ApiEventChatResponse } {
  const server = new ChatServer();
  server.join("ana", "Ana", { readPosition });
  server.join("ben", "Ben");
  for (let index = 1; index <= count; index += 1) server.write("ben", `Message ${index}`, { minutesAgo: count - index });
  return { server, response: server.read("ana") };
}

const places = (messages: readonly ApiEventChatMessage[]) => messages.map(({ position }) => position);
const waiting = (id: string, body = "Hi"): OutgoingMessage => ({ id, body, reply: null, writtenAt: new Date().toISOString(), problem: null });

test.describe("What a chat holds", () => {
  test("keeps the server's order however the news arrives, and one of each", () => {
    const { server, response } = read(2);
    const third = server.write("ben", "Third");
    const fourth = server.write("ben", "Fourth");
    const [, , late, latest] = server.read("ana").messages;
    let state = withNews(chatState(response), [latest!], 4);
    state = withNews(state, [late!], 4);
    state = withNews(state, [late!, latest!], 4);
    expect(places(state.messages)).toEqual([1, 2, 3, 4]);
    expect(state.messages.slice(2).map(({ id }) => id)).toEqual([third, fourth]);
    expect(state.room.message_count).toBe(4);
    expect(state.heard).toBe(4);
  });

  test("an older copy of a message never replaces a newer one", () => {
    const { server, response } = read(1);
    const before = server.read("ana").messages[0]!;
    server.edit("ben", before.id, "Changed");
    const after = server.read("ana").messages[0]!;
    const state = withMessages(withMessages(chatState(response), [after]), [before]);
    expect(state.messages.map(({ body }) => body)).toEqual(["Changed"]);
  });

  test("a message leaves the waiting ones once the server has it, by whichever way that is heard", () => {
    const { server, response } = read(1);
    const id = server.write("ana", "Mine");
    const mine = server.read("ana").messages[1]!;
    const before = chatState(response, [waiting(id), waiting("other")]);
    for (const state of [withMessages(before, [mine]), withNews(before, [mine], 2), withJoined(before, server.read("ana")), withJoined(before, server.read("ana", 1))]) {
      expect(state.outgoing.map((message) => message.id)).toEqual(["other"]);
      expect(places(state.messages)).toEqual([1, 2]);
    }
    expect(chatState(server.read("ana"), [waiting(id)]).outgoing).toEqual([]);
  });

  test("a change to a message further up than the page has loaded waits for its page", () => {
    const { server, response } = read(120);
    expect(response.messages).toHaveLength(50);
    const old = server.earlier("ana", 30).messages[0]!;
    server.edit("ben", old.id, "Changed");
    let state = withNews(chatState(response), [server.earlier("ana", 2).messages[0]!], 120);
    expect(places(state.messages)[0]).toBe(71);
    state = withPage(state, server.earlier("ana", 71), 71);
    state = withPage(state, server.earlier("ana", 21), 21);
    expect(places(state.messages)).toEqual(Array.from({ length: 120 }, (_, index) => index + 1));
    expect(state.messages[0]!.body).toBe("Changed");
    expect(state.earlier).toBe(false);
  });

  test("counts what others wrote and the reader has not seen", () => {
    const { server } = read(5, 2);
    server.write("ana", "Mine");
    server.remove("ben", server.written[4]!.id);
    expect(unreadMessages(server.read("ana"))).toHaveLength(2);
  });
});

test.describe("The lines of a chat", () => {
  const kinds = (rows: ReturnType<typeof chatRows>) => rows.map((row) => row.kind === "message" && row.leads ? `${row.kind}*` : row.kind);

  test("a run of one person's messages has one name, until five minutes pass or somebody else writes", () => {
    const server = new ChatServer();
    server.join("ana", "Ana");
    server.join("ben", "Ben");
    const noon = new Date().setHours(12, 0, 0, 0);
    const ago = (minute: number) => (Date.now() - (noon + minute * 60_000)) / 60_000;
    for (const [by, minute] of [["ben", 0], ["ben", 1], ["ben", 7], ["ana", 8], ["ana", 9]] as const) server.write(by, "Hi", { minutesAgo: ago(minute) });
    expect(kinds(chatRows(server.read("ana").messages, [], null))).toEqual(["day", "message*", "message", "message*", "message*", "message"]);
  });

  test("one line stands over what is new, and never over the reader's own", () => {
    const { server } = read(3, 1);
    const rows = chatRows(server.read("ana").messages, [], 1);
    expect(rows.filter(({ kind }) => kind === "unread")).toHaveLength(1);
    expect(rows[rows.findIndex(({ kind }) => kind === "unread") + 1]).toMatchObject({ kind: "message", leads: true, message: { position: 2 } });
    expect(chatRows(server.read("ben").messages, [], 1).some(({ kind }) => kind === "unread")).toBe(false);
  });

  test("a message keeps its line when it arrives", () => {
    const { server, response } = read(1);
    const id = server.write("ana", "Mine");
    const before = chatRows(response.messages, [waiting(id, "Mine")], null).at(-1)!;
    const after = chatRows(server.read("ana").messages, [], null).at(-1)!;
    expect(before).toMatchObject({ kind: "message", key: id, leads: true });
    expect(after).toMatchObject({ kind: "message", key: id, leads: true });
  });
});

test.describe("The words of a message", () => {
  const links = (body: string) => textParts(body).filter(({ href }) => href !== null).map(({ href }) => href);

  test("finds the links people write, without the sentence around them", () => {
    expect(links("See https://lu.ma/abc?x=1&y=2.")).toEqual(["https://lu.ma/abc?x=1&y=2"]);
    expect(links("(tickets: eventbrite.ca/e/123)")).toEqual(["https://eventbrite.ca/e/123"]);
    expect(links("https://en.wikipedia.org/wiki/Go_(game)")).toEqual(["https://en.wikipedia.org/wiki/Go_(game)"]);
    expect(links("www.uwaterloo.ca/map, or discord.gg/abc!")).toEqual(["https://www.uwaterloo.ca/map", "https://discord.gg/abc"]);
  });

  test("leaves alone what is no address", () => {
    for (const body of ["Room 2.30", "ok.then", "e.g. this", "sam@uwaterloo.ca", "javascript:alert(1)", "3.5 stars"]) expect(links(body)).toEqual([]);
  });

  test("loses no character of a message", () => {
    for (const body of ["a https://x.io b", "x.com/y)", "(see www.a.ca).", "hi\n\nhttps://b.co\n", "مرحبا www.a.ca شكرا"]) {
      expect(textParts(body).map(({ text }) => text).join("")).toBe(body);
    }
  });

  test("draws up to three emoji large, and no numbers or words", () => {
    for (const body of ["🎉", "👨‍👩‍👧 🇨🇦", "👍🏽👍🏽👍🏽", "❤️"]) expect(isLargeEmoji(body), body).toBe(true);
    for (const body of ["🎉🎉🎉🎉", "1", "12", "#", "ok 🎉", ""]) expect(isLargeEmoji(body), body).toBe(false);
  });
});

test.describe("The questions an event leaves open", () => {
  const NOW = Date.parse("2027-01-02T17:00:00Z");
  const at = (hours: number) => [{ dtstart_utc: new Date(NOW + hours * 3_600_000).toISOString(), dtend_utc: new Date(NOW + (hours + 2) * 3_600_000).toISOString() }] as never;

  test("asks only what the event does not say, and at most three", () => {
    expect(openQuestions({ location: "DC 1350", food: ["Pizza"], price: 0, occurrences: at(5) }, NOW)).toEqual(["alone"]);
    expect(openQuestions({ location: "TBA", food: [], price: null, occurrences: at(5) } as never, NOW)).toEqual(["place", "food", "alone"]);
    expect(openQuestions({ location: "SLC", food: null, price: null, occurrences: at(5) } as never, NOW)).toEqual(["food", "price", "alone"]);
  });

  test("asks how it was once it is over", () => {
    expect(openQuestions({ location: null, food: null, price: null, occurrences: at(-9) } as never, NOW)).toEqual(["howWasIt", "nextOne"]);
  });
});
