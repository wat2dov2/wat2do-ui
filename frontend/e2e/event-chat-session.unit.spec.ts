import { expect, test } from "@playwright/test";

import type { EventChatServer } from "../src/features/event-chat/api/eventChat.api";
import { EventChatSession } from "../src/features/event-chat/lib/chatSession";
import type { OutgoingMessage } from "../src/features/event-chat/lib/chatState";
import { ApiError } from "../src/shared/services/apiClient";
import { ChatServer, Refusal } from "./event-chat-server";

/*
 * An event's chat in the page, against a server that breaks: what somebody
 * writes arrives once and in order, whatever happens to the connection.
 */

const PACE = {
  retryMs: 5, longestRetryMs: 20, heldMs: 200, beginMs: 300, silentMs: 400, staleMs: 100, awayMs: 60_000,
  lostMs: 30, giveUpMs: 150, tooFastMs: 10, typingMs: 30, readMs: 5,
};

/** Enough of a browser for a chat: whether it is online, and whether its page is looked at. */
const browser = { online: true, window: new EventTarget(), document: Object.assign(new EventTarget(), { visibilityState: "visible" }) };

const own = (["window", "document", "navigator"] as const).map((name) => [name, Object.getOwnPropertyDescriptor(globalThis, name)] as const);

test.beforeAll(() => {
  Object.defineProperty(globalThis, "window", { value: browser.window, configurable: true });
  Object.defineProperty(globalThis, "document", { value: browser.document, configurable: true });
  Object.defineProperty(globalThis, "navigator", { value: { get onLine() { return browser.online; } }, configurable: true });
});
// The tests of other files run in the same process, without a browser.
test.afterAll(() => {
  for (const [name, descriptor] of own) {
    if (descriptor) Object.defineProperty(globalThis, name, descriptor);
    else Reflect.deleteProperty(globalThis, name);
  }
});
test.beforeEach(() => { browser.online = true; });

const goOffline = () => { browser.online = false; browser.window.dispatchEvent(new Event("offline")); };
const goOnline = () => { browser.online = true; browser.window.dispatchEvent(new Event("online")); };

/** The server as this person's page reaches it: what the network does to a request, it does here. */
function reach(server: ChatServer, userId: string): EventChatServer {
  const ask = async <T>(work: () => T | Promise<T>): Promise<T> => {
    await new Promise((resolve) => setTimeout(resolve, 1));
    if (!browser.online || server.down) throw new TypeError("Failed to fetch");
    try {
      return await work();
    } catch (error) {
      throw error instanceof Refusal ? new ApiError(error.status, { detail: error.message, code: error.code }) : error;
    }
  };
  return {
    listen: async (after, signal, onEvent) => {
      let end = () => {};
      const ended = new Promise<void>((resolve) => { end = resolve; });
      const stop = await ask(() => server.listen(userId, after, onEvent, end));
      signal.addEventListener("abort", end);
      await ended;
      stop();
    },
    earlier: (before) => ask(() => server.earlier(userId, before)),
    send: ({ id, body, replyTo }) => ask(() => server.send(userId, { id, body, reply_to: replyTo })),
    edit: (id, body) => ask(() => server.edit(userId, id, body)),
    remove: (id) => ask(() => server.remove(userId, id)),
    react: (id, emoji) => ask(() => server.react(userId, id, emoji)),
    report: (id) => ask(() => server.report(userId, id)),
    keep: (id) => ask(() => server.keep(userId, id)),
    typing: () => ask(() => server.typing(userId)),
    read: (position) => ask(() => server.seen(userId, position)),
    mute: (personId, muted) => ask(() => server.mute(personId, muted)),
    block: (personId, blocked) => ask(() => server.block(userId, personId, blocked)),
    change: (room) => ask(() => server.changeRoom(room)),
  };
}

function withPeople(): ChatServer {
  const server = new ChatServer();
  server.join("ana", "Ana");
  server.join("ben", "Ben");
  return server;
}

/** Somebody's page with the chat open. */
function open(server: ChatServer, userId: string, options: ConstructorParameters<typeof EventChatSession>[2] = {}) {
  const session = new EventChatSession(reach(server, userId), server.read(userId), { pace: PACE, ...options });
  return { session, close: session.watch() };
}

const bodies = (session: EventChatSession) => session.getState().messages.map(({ body }) => body);
const isLive = (session: EventChatSession) => expect.poll(() => session.getState().link).toBe("live");
const everythingSent = (session: EventChatSession) => expect.poll(() => session.getState().outgoing.length).toBe(0);
const numbered = (count: number, name = "") => Array.from({ length: count }, (_, index) => `${name}${index + 1}`);

test("what one person writes is on their page at once and on the other's right after", async () => {
  const server = withPeople();
  const ana = open(server, "ana");
  const ben = open(server, "ben");
  await Promise.all([isLive(ana.session), isLive(ben.session)]);
  ana.session.send("Anyone going alone?", null);
  expect(ana.session.getState().outgoing).toMatchObject([{ body: "Anyone going alone?", problem: null }]);
  await expect.poll(() => bodies(ben.session)).toEqual(["Anyone going alone?"]);
  await everythingSent(ana.session);
  expect(bodies(ana.session)).toEqual(["Anyone going alone?"]);
  ana.close();
  ben.close();
  await expect.poll(() => server.listening).toBe(0);
});

test("a connection cut again and again in the middle of writing loses and doubles nothing", async () => {
  const server = withPeople();
  const ana = open(server, "ana");
  const ben = open(server, "ben");
  for (let index = 0; index < 40; index += 1) {
    ana.session.send(`a${index + 1}`, null);
    ben.session.send(`b${index + 1}`, null);
    if (index % 5 === 2) server.cut();
    if (index % 7 === 3) server.lostAnswers += 2;
    if (index === 15) server.down = true;
    if (index === 24) server.down = false;
    await new Promise((resolve) => setTimeout(resolve, 4));
  }
  await Promise.all([everythingSent(ana.session), everythingSent(ben.session)]);
  const written = server.written.map(({ body }) => body);
  expect(written.filter((body) => body.startsWith("a"))).toEqual(numbered(40, "a"));
  expect(written.filter((body) => body.startsWith("b"))).toEqual(numbered(40, "b"));
  await expect.poll(() => bodies(ana.session)).toEqual(written);
  await expect.poll(() => bodies(ben.session)).toEqual(written);
  ana.close();
  ben.close();
});

test("offline, messages wait as long as it takes and then go in order", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  await isLive(session);
  goOffline();
  server.cut();
  ["One", "Two", "Three"].forEach((body) => session.send(body, null));
  expect(session.getState().online).toBe(false);
  // Longer than a message waits for a server that does not answer.
  await new Promise((resolve) => setTimeout(resolve, PACE.giveUpMs * 2));
  expect(session.getState().outgoing.map(({ problem }) => problem)).toEqual([null, null, null]);
  goOnline();
  await everythingSent(session);
  expect(server.written.map(({ body }) => body)).toEqual(["One", "Two", "Three"]);
  close();
});

test("a server that stays away is said to be lost, a message waits for its writer, and both come back", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  await isLive(session);
  server.down = true;
  server.cut();
  session.send("Hello?", null);
  await expect.poll(() => session.getState().link).toBe("lost");
  await expect.poll(() => session.getState().outgoing[0]?.problem).toBe("unreachable");
  server.down = false;
  await isLive(session);
  session.retry(session.getState().outgoing[0]!.id);
  await everythingSent(session);
  expect(server.written.map(({ body }) => body)).toEqual(["Hello?"]);
  close();
});

test("a short break is never mentioned", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  await isLive(session);
  const links: string[] = [];
  session.subscribe(() => links.push(session.getState().link));
  server.cut();
  await expect.poll(() => links.at(-1)).toBe("live");
  expect(links).not.toContain("lost");
  close();
});

test("what was said, changed and deleted during a break is there after it", async () => {
  const server = withPeople();
  const first = server.write("ben", "First");
  const second = server.write("ben", "Second");
  const { session, close } = open(server, "ana");
  await isLive(session);
  server.down = true;
  server.cut();
  server.write("ben", "Third");
  server.edit("ben", first, "First, changed");
  server.remove("ben", second);
  server.down = false;
  await expect.poll(() => bodies(session)).toEqual(["First, changed", null, "Third"]);
  expect(session.getState().messages.map(({ state }) => state)).toEqual(["shown", "deleted", "shown"]);
  close();
});

test("a connection that died without a word is given up and made anew", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana", { pace: { ...PACE, silentMs: 60 } });
  await isLive(session);
  server.write("ben", "Heard");
  await expect.poll(() => bodies(session)).toEqual(["Heard"]);
  const joins: number[] = [];
  session.subscribe(() => { if (session.getState().link !== "live") joins.push(Date.now()); });
  // Nothing is said and nothing ends: only the silence tells.
  await expect.poll(() => joins.length).toBeGreaterThan(0);
  await isLive(session);
  close();
});

test("messages that were on their way survive a reload", async () => {
  const server = withPeople();
  let kept: readonly OutgoingMessage[] = [];
  const keep = (outgoing: readonly OutgoingMessage[]) => { kept = outgoing; };
  const before = open(server, "ana", { keep });
  await isLive(before.session);
  // The first one arrives and only its answer is lost; the second never leaves.
  server.lostAnswers = 1;
  before.session.send("Arrived", null);
  await expect.poll(() => server.written.length).toBe(1);
  server.down = true;
  server.cut();
  before.session.send("Never left", null);
  before.close();
  expect(kept.map(({ body }) => body)).toContain("Never left");
  const left = [...kept];
  server.down = false;

  const after = open(server, "ana", { keep, outgoing: left });
  await everythingSent(after.session);
  await expect.poll(() => server.written.map(({ body }) => body)).toEqual(["Arrived", "Never left"]);
  expect(kept).toEqual([]);
  after.close();
});

test("a closed chat still sends what was written in it, and is let go only after that", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  await isLive(session);
  let letThrough = () => {};
  server.gate = new Promise((resolve) => { letThrough = resolve; });
  session.send("Bye", null);
  close();
  expect(session.idle).toBe(false);
  letThrough();
  await expect.poll(() => session.idle).toBe(true);
  expect(server.written.map(({ body }) => body)).toEqual(["Bye"]);
});

test("a refused message says why and holds nothing else up", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  await isLive(session);
  for (const code of ["links_too_early", "refused_word", "same_text_again", "muted", "hosts_only", "over"] as const) {
    server.refusals = [new Refusal(400, code)];
    session.send(`${code}?`, null);
    session.send(`after ${code}`, null);
    await expect.poll(() => session.getState().outgoing.map(({ problem }) => problem)).toEqual([code]);
    session.discard(session.getState().outgoing[0]!.id);
  }
  expect(server.written).toHaveLength(6);
  close();
});

test("too many messages at once only take longer", async () => {
  const server = withPeople();
  const { session, close } = open(server, "ana");
  server.refusals = [new Refusal(429), new Refusal(429)];
  ["One", "Two"].forEach((body) => session.send(body, null));
  await everythingSent(session);
  expect(server.written.map(({ body }) => body)).toEqual(["One", "Two"]);
  close();
});

test("a chat that is gone or a sign-in that ran out is not asked again", async () => {
  for (const [status, ended] of [[404, "missing"], [401, "signed_out"]] as const) {
    const server = withPeople();
    let asked = 0;
    const session = new EventChatSession({
      ...reach(server, "ana"),
      listen: async () => { asked += 1; throw new ApiError(status, {}); },
    }, server.read("ana"), { pace: PACE });
    const close = session.watch();
    await expect.poll(() => session.getState().ended).toBe(ended);
    await new Promise((resolve) => setTimeout(resolve, 60));
    expect(asked).toBe(1);
    close();
  }
});

test("a change shows at once and is taken back when the server does not agree", async () => {
  const server = withPeople();
  const id = server.write("ben", "Hi", { reactions: { ben: "👍" } });
  const { session, close } = open(server, "ana");
  await isLive(session);
  const reactions = () => session.getState().messages[0]!.reactions;

  const liked = session.react(id, "👍");
  expect(reactions()).toEqual([{ emoji: "👍", count: 2, mine: true }]);
  await liked;
  await session.react(id, "🎉");
  expect(reactions()).toEqual([{ emoji: "👍", count: 1, mine: false }, { emoji: "🎉", count: 1, mine: true }]);
  await session.react(id, "🎉");
  expect(reactions()).toEqual([{ emoji: "👍", count: 1, mine: false }]);

  server.down = true;
  const failed = session.react(id, "❤️");
  expect(reactions()).toHaveLength(2);
  await expect(failed).rejects.toThrow();
  expect(reactions()).toEqual([{ emoji: "👍", count: 1, mine: false }]);
  close();
});

test("blocking somebody hides what they wrote before, and taking it back brings it again", async () => {
  const server = withPeople();
  server.write("ben", "Rude");
  const { session, close } = open(server, "ana");
  await isLive(session);
  await session.block("person-ben", true);
  await expect.poll(() => session.getState().messages[0]!.state).toBe("blocked");
  expect(session.getState().viewer?.blocked.map(({ name }) => name)).toEqual(["Ben"]);
  await session.block("person-ben", false);
  await expect.poll(() => bodies(session)).toEqual(["Rude"]);
  close();
});

test("others hear of typing, and it ends with the message", async () => {
  const server = withPeople();
  const ana = open(server, "ana");
  const ben = open(server, "ben");
  await Promise.all([isLive(ana.session), isLive(ben.session)]);
  ben.session.typed();
  await expect.poll(() => ana.session.getState().typing.map(({ name }) => name)).toEqual(["Ben"]);
  expect(ben.session.getState().typing).toEqual([]);
  ben.session.send("Done", null);
  await expect.poll(() => bodies(ana.session)).toEqual(["Done"]);
  expect(ana.session.getState().typing).toEqual([]);
  ana.close();
  ben.close();
});

test("what was seen is told once, together", async () => {
  const server = withPeople();
  numbered(5).forEach((body) => server.write("ben", body));
  const { session, close } = open(server, "ana");
  await isLive(session);
  [2, 4, 5, 3].forEach((position) => session.seen(position));
  expect(session.getState().viewer?.read_position).toBe(5);
  await expect.poll(() => server.members.get("ana")!.readPosition).toBe(5);
  close();
});

test("what was seen before the connection began, or while the room changed, is not taken back", async () => {
  const server = withPeople();
  for (const body of numbered(5)) server.write("ben", body);
  server.down = true;
  const { session, close } = open(server, "ana");
  session.seen(5);
  server.down = false;
  await isLive(session);
  expect(session.getState().viewer?.read_position).toBe(5);
  await expect.poll(() => server.members.get("ana")!.readPosition).toBe(5);
  session.seen(6);
  server.changeRoom({ slow_seconds: 30 });
  await expect.poll(() => session.getState().room.slow_seconds).toBe(30);
  expect(session.getState().viewer?.read_position).toBe(6);
  close();
});

test("a report of what was seen that got lost is made again", async () => {
  const server = withPeople();
  for (const body of numbered(5)) server.write("ben", body);
  const answers = reach(server, "ana");
  let refused = 0;
  const session = new EventChatSession({
    ...answers,
    read: async (position) => { if (refused === 0) { refused += 1; throw new ApiError(503, {}); } return answers.read(position); },
  }, server.read("ana"), { pace: PACE });
  const close = session.watch();
  await isLive(session);
  session.seen(5);
  await expect.poll(() => refused).toBe(1);
  expect(server.members.get("ana")!.readPosition).toBe(0);
  server.cut();
  await expect.poll(() => server.members.get("ana")!.readPosition).toBe(5);
  close();
});

test("whoever reads further up keeps their place when the newest messages are read anew", async () => {
  const server = withPeople();
  server.join("cleo", "Cleo");
  for (let index = 1; index <= 130; index += 1) server.write(index === 60 ? "cleo" : "ben", String(index));
  const answers = reach(server, "ana");
  let isCutOff = false;
  const session = new EventChatSession({
    ...answers,
    earlier: (before) => { if (isCutOff) throw new ApiError(503, {}); return answers.earlier(before); },
  }, server.read("ana"), { pace: { ...PACE, awayMs: 0 } });
  const close = session.watch();
  await isLive(session);
  await session.loadEarlier();
  const places = () => session.getState().messages.map(({ position }) => position);
  expect(places()[0]).toBe(31);

  const firsts: number[] = [];
  session.subscribe(() => firsts.push(places()[0]!));
  server.deleteAccount("cleo");
  for (let index = 131; index <= 135; index += 1) server.write("ben", String(index));
  server.cut();
  // What nobody was told of is found too, and no message between was ever missing.
  await expect.poll(() => places().includes(60)).toBe(false);
  await expect.poll(() => places().at(-1)).toBe(135);
  expect(Math.max(...firsts)).toBe(31);
  expect(places()).toEqual(Array.from({ length: 135 }, (_, index) => index + 1).filter((place) => place >= places()[0]! && place !== 60));

  // What cannot be read again goes, and can be loaded.
  isCutOff = true;
  server.cut();
  await expect.poll(() => places()[0]).toBe(86);
  expect(session.getState().earlier).toBe(true);
  isCutOff = false;
  await session.loadEarlier();
  expect(places()[0]).toBe(35);
  close();
});

test("a message the page let go of can still be changed, and a failure is said", async () => {
  const server = withPeople();
  const old = server.write("ana", "Old");
  for (const body of numbered(60)) server.write("ben", body);
  const { session, close } = open(server, "ana");
  await isLive(session);
  expect(bodies(session)).not.toContain("Old");
  await session.edit(old, "Changed");
  expect(server.written[0]!.body).toBe("Changed");
  server.down = true;
  await expect(session.remove(old)).rejects.toThrow();
  close();
});

test("old messages of somebody blocked are hidden even when the next connection fails", async () => {
  const server = withPeople();
  server.write("ben", "Rude");
  const answers = reach(server, "ana");
  let failures = 0;
  const session = new EventChatSession({
    ...answers,
    listen: (...asked) => { if (failures > 0) { failures -= 1; throw new ApiError(503, {}); } return answers.listen(...asked); },
  }, server.read("ana"), { pace: PACE });
  const close = session.watch();
  await isLive(session);
  failures = 2;
  await session.block("person-ben", true);
  await expect.poll(() => session.getState().messages[0]!.state).toBe("blocked");
  expect(failures).toBe(0);
  close();
});

test("a first name counts from then on: it is not asked for again, and nobody sees themselves type", async () => {
  const server = withPeople();
  server.join("ana", null);
  // Only the name may bring a new connection.
  const { session, close } = open(server, "ana", { pace: { ...PACE, silentMs: 60_000 } });
  await isLive(session);
  const links: string[] = [];
  session.subscribe(() => links.push(session.getState().link));
  session.takeName(server.takeProfile("ana", { name: "Ana", shows_photo: false }));
  await expect.poll(() => links.includes("joining") && links.at(-1) === "live").toBe(true);
  server.typing("ana");
  server.typing("ben");
  server.changeRoom({ slow_seconds: 30 });
  await expect.poll(() => session.getState().room.slow_seconds).toBe(30);
  expect(session.getState().viewer?.person?.name).toBe("Ana");
  expect(session.getState().typing.map(({ name }) => name)).toEqual(["Ben"]);
  close();
});

test("nothing of one person goes out after they signed out", async () => {
  const server = withPeople();
  let kept: readonly OutgoingMessage[] = [];
  const { session, close } = open(server, "ana", { pace: { ...PACE, tooFastMs: 60_000 }, keep: (outgoing) => { kept = outgoing; } });
  await isLive(session);
  server.refusals = [new Refusal(429)];
  session.send("Mine alone", null);
  await expect.poll(() => server.refusals.length).toBe(0);
  // It wakes what waits to be sent again.
  session.end();
  expect(kept).toEqual([]);
  await expect.poll(() => server.listening).toBe(0);
  await new Promise((resolve) => setTimeout(resolve, 100));
  expect(server.written).toEqual([]);
  close();
  expect(session.idle).toBe(true);
});

test("a sign-in that is back goes on where it ended", async () => {
  const server = withPeople();
  const answers = reach(server, "ana");
  let isSignedIn = false;
  const ask = <T>(work: () => Promise<T>) => (isSignedIn ? work() : Promise.reject(new ApiError(401, {})));
  const session = new EventChatSession({
    ...answers, listen: (...asked) => ask(() => answers.listen(...asked)), send: (message) => ask(() => answers.send(message)),
  }, server.read("ana"), { pace: PACE });
  const close = session.watch();
  session.send("Still here", null);
  await expect.poll(() => session.getState().ended).toBe("signed_out");
  isSignedIn = true;
  session.begin();
  await isLive(session);
  await everythingSent(session);
  expect(server.written.map(({ body }) => body)).toEqual(["Still here"]);
  close();
});
