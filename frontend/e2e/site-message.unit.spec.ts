import { expect, test } from "@playwright/test";
import i18next, { type TFunction } from "i18next";
import siteMessages from "../../backend/controlbox/site_messages.json" with { type: "json" };
import { cornerControls } from "../src/app/cornerControls";
import { rateSiteMessage, submitSiteMessage } from "../src/features/contact/api/contact.api";
import { solveProofOfWork } from "../src/features/contact/lib/proofOfWork";
import { buildSiteMessage, rowsOnPage } from "../src/features/contact/lib/siteMessage";
import { describeStep, paceSteps, type SiteMessageStep } from "../src/features/contact/lib/steps";
import en from "../src/shared/locales/en.json" with { type: "json" };
import fr from "../src/shared/locales/fr.json" with { type: "json" };
import { readServerSentEvents } from "../src/shared/services/serverSentEvents";
import type { Event } from "../src/shared/types";
import { makeEvent } from "./campus-fixture";
import challenge from "./site-message-challenge.json" with { type: "json" };

const conversationId = "0b9f6a52-5d0c-4a39-9d8e-0c3a4f1d2e6b";
const page = { hostname: "uwaterloo.wat2do.io", pathname: "/events" };

test("a message is trimmed and names its page and school", () => {
  expect(buildSiteMessage({ conversationId, body: "  instagram.com/p/abc\n" }, page)).toEqual({
    conversation_id: conversationId,
    body: "instagram.com/p/abc",
    page_path: "/events",
    school: "uwaterloo",
  });
});

test("every address names the school its pages show", () => {
  for (const [hostname, school] of [
    // Wat2Do's own address and the previews show the default school.
    ["wat2do.io", "uwaterloo"],
    ["www.wat2do.io", "uwaterloo"],
    ["wat2do.localhost", "uwaterloo"],
    ["localhost", "uwaterloo"],
    ["127.0.0.1", "uwaterloo"],
    ["d1234abcdef8.cloudfront.net", "uwaterloo"],
    ["uwaterloo.wat2do.io", "uwaterloo"],
    ["utsg.wat2do.io", "utsg"],
    ["utsg.wat2do.localhost", "utsg"],
  ]) {
    expect(buildSiteMessage({ conversationId, body: "Hi" }, { hostname, pathname: "/" })?.school, hostname).toBe(school);
  }
});

test("nothing but spaces is not a message", () => {
  expect(buildSiteMessage({ conversationId, body: " \n " }, page)).toBeNull();
});

test("a long address never keeps a message from being sent", () => {
  const message = buildSiteMessage({ conversationId, body: "Hi" }, { ...page, pathname: `/${"x".repeat(5000)}` });
  expect(message?.page_path).toHaveLength(siteMessages.maximum_page_path_length);
});

test("a message says what the rows at the top of the events page show, in their order", () => {
  const now = Date.now();
  const event = (id: number, startsInHours: number, more: Partial<Event> = {}) => ({
    ...makeEvent(0), id, title: `Event ${id}`, club_id: id, featured: false, verified: false,
    source_image_url: `https://media.wat2do.io/event-images/${id}.jpg`,
    title_svg: `<svg viewBox="0 0 400 80"><text x="200" y="60">EVENT ${id}</text></svg>`,
    announced_at: new Date(now - 48 * 3_600_000).toISOString(),
    occurrences: [{ id, event_id: id, dtstart_utc: new Date(now + startsInHours * 3_600_000).toISOString(), dtend_utc: null }],
    ...more,
  }) as Event;
  const undrawn = { title_svg: null, announced_at: new Date(now - 3_600_000).toISOString() };
  expect(rowsOnPage([event(1, 9), event(2, 5, { featured: true }), event(3, 2, undrawn)], now, null)).toEqual({
    featured_event_ids: [2, 1],
    new_event_ids: [3],
  });
  // An empty row is said too: it is not the same as not knowing.
  expect(rowsOnPage([], now, null)).toEqual({ featured_event_ids: [], new_event_ids: [] });
  const many = Array.from({ length: siteMessages.maximum_row_events + 1 }, (_, id) => event(id + 1, 5, { featured: true }));
  expect(rowsOnPage(many, now, null).featured_event_ids).toHaveLength(siteMessages.maximum_row_events);
});

test("a challenge from the API is solved and sent back with its solution", async () => {
  const proof = JSON.parse(atob(await solveProofOfWork(challenge)));
  expect(proof.challenge).toEqual(challenge);
  // The key it was made with, which the API checks by its signature.
  expect(proof.solution).toMatchObject({
    counter: 200,
    derivedKey: "f0d54dda433f22c326c0ef389788eacb19e9ab32c0abdb4d370fb9bbc60503f8",
  });
});

/** A body that arrives in `parts`, and breaks off after them when `broken`. */
function arriving(parts: Uint8Array[], broken = false): ReadableStream<Uint8Array> {
  return new ReadableStream({
    pull(controller) {
      const part = parts.shift();
      if (part) controller.enqueue(part);
      else if (broken) controller.error(new TypeError("network error"));
      else controller.close();
    },
  });
}
const bytes = (text: string) => new TextEncoder().encode(text);
const written = (events: object[]) => events.map((event) => `data: ${JSON.stringify(event)}\n\n`).join("");

test.describe("an answer on its way", () => {
  const steps = [{ type: "reading" }, { type: "searching", listing: "events", words: "crêpes", from: null, to: null }];
  const noCards = { clubs: [], lists: [], places: [], noted: null, questions: [] };
  const messageId = "5d0c6a52-4a39-4b1e-8d8e-1f2e6b0c3a4f";
  const answer = { type: "answer", reply: "It's tomorrow.", message_id: messageId, events: [], positions: [], cards: { ...noCards, places: ["map"] }, can_write_back: true };
  const originalFetch = globalThis.fetch;
  const originalError = console.error;
  const originalWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
  test.beforeEach(() => {
    Object.defineProperty(globalThis, "window", { configurable: true, value: { location: { origin: "https://wat2do.io" } } });
  });
  test.afterEach(() => {
    globalThis.fetch = originalFetch;
    console.error = originalError;
    if (originalWindow) Object.defineProperty(globalThis, "window", originalWindow);
    else Reflect.deleteProperty(globalThis, "window");
  });

  /** Sends a message that `answered` is the response to, and says what was heard of it. */
  async function send(answered: () => Response) {
    globalThis.fetch = async (input) => (String(input).endsWith("/challenge") ? Response.json(challenge) : answered());
    const heard: SiteMessageStep[] = [];
    const message = buildSiteMessage({ conversationId, body: "crêpes?" }, page)!;
    return { answer: await submitSiteMessage(message, (step) => heard.push(step)), heard };
  }

  test("events are read as they arrive, wherever the network cuts them", async () => {
    const whole = bytes(written([...steps, answer]));
    for (let at = 1; at < whole.length; at++) {
      const events: unknown[] = [];
      await readServerSentEvents(arriving([whole.slice(0, at), whole.slice(at)]), (event) => events.push(event));
      expect(events, `cut at ${at}`).toEqual([...steps, answer]);
    }
  });

  test("its steps are heard and it comes back, also without them", async () => {
    const all = await send(() => new Response(arriving([bytes(written([...steps, answer]))]), { status: 201 }));
    expect(all).toEqual({ answer, heard: steps });
    const alone = await send(() => new Response(arriving([bytes(written([answer]))]), { status: 201 }));
    expect(alone).toEqual({ answer, heard: [] });
  });

  test("an API older than the page shows its answer without cards or thumbs", async () => {
    const older = { ...answer, cards: undefined, message_id: undefined };
    const { answer: shown } = await send(() => new Response(arriving([bytes(written([older]))]), { status: 201 }));
    expect(shown).toEqual({ ...older, cards: noCards, message_id: null });
  });

  test("one that broke off is left to a person, as the message is kept", async () => {
    console.error = () => {};
    const { answer: left, heard } = await send(() => new Response(arriving([bytes(written(steps))], true), { status: 201 }));
    expect(left).toEqual({ reply: null, message_id: null, events: [], positions: [], cards: noCards, can_write_back: false });
    expect(heard).toEqual(steps);
  });

  test("what the visitor thinks of it goes to its message", async () => {
    const sent: unknown[] = [];
    globalThis.fetch = async (input, init) => {
      sent.push([init?.method, String(input), JSON.parse(String(init?.body))]);
      return new Response(null, { status: 204 });
    };
    await rateSiteMessage(messageId, { conversation_id: conversationId, rating: "bad" });
    await rateSiteMessage(messageId, { conversation_id: conversationId, rating: null });
    expect(sent).toEqual(["bad", null].map((rating) => [
      "PUT", expect.stringMatching(new RegExp(`/site-messages/${messageId}/rating$`)), { conversation_id: conversationId, rating },
    ]));
  });

  test("a refused message fails with the API's words", async () => {
    await expect(send(() => Response.json({ detail: "Too many messages" }, { status: 429 }))).rejects.toThrow("Too many messages");
  });
});

test.describe("the steps of an answer", () => {
  const reading: SiteMessageStep = { type: "reading" };
  const searching: SiteMessageStep = { type: "searching", listing: "events", words: "pizza", from: null, to: null };
  const found: SiteMessageStep = { type: "found", listing: "events", count: 6 };

  /** What is shown, and when, of steps told at `told` until the answer comes. */
  function shownOf(told: [number, SiteMessageStep][], answeredAt: number): [number, string][] {
    const original = { setTimeout: globalThis.setTimeout, clearTimeout: globalThis.clearTimeout };
    const timers = new Map<number, { at: number; run: () => void }>();
    let now = 0;
    let last = 0;
    globalThis.setTimeout = ((run: () => void, ms: number) => {
      timers.set(++last, { at: now + ms, run });
      return last;
    }) as unknown as typeof setTimeout;
    globalThis.clearTimeout = ((timer: number) => void timers.delete(timer)) as typeof clearTimeout;
    try {
      const shown: [number, string][] = [];
      const steps = paceSteps((step) => shown.push([now, step.type]));
      for (now = 0; now <= answeredAt + 5000; now += 10) {
        for (const [at, step] of told) if (at === now) steps.add(step);
        if (now === answeredAt) steps.stop();
        for (const [timer, { at, run }] of timers) {
          if (at > now) continue;
          timers.delete(timer);
          run();
        }
      }
      return shown;
    } finally {
      Object.assign(globalThis, original);
    }
  }

  test("a quick answer shows none", () => {
    expect(shownOf([[0, reading], [200, { type: "writing" }]], 290)).toEqual([]);
  });

  test("the first one shown is the one under way, and the rest follow as they come", () => {
    expect(shownOf([[0, reading], [180, searching], [320, found], [3000, { type: "writing" }]], 4000)).toEqual([
      [300, "searching"],
      // Found at once, but the search stays long enough to be read.
      [900, "found"],
      [3000, "writing"],
    ]);
  });

  test("an answer does not wait for steps still to be shown", () => {
    const quick: [number, SiteMessageStep][] = [[0, reading], [400, searching], [410, found], [420, searching], [430, found]];
    expect(shownOf(quick, 1600)).toEqual([[300, "reading"], [900, "searching"], [1500, "found"]]);
  });

  test("each one says in the reader's language what was searched for and found", async () => {
    const i18n = i18next.createInstance();
    await i18n.init({
      lng: "en", fallbackLng: "en", interpolation: { escapeValue: false },
      resources: { en: { translation: en }, fr: { translation: fr } },
    });
    const say = (step: SiteMessageStep, language = "en") =>
      describeStep(step, i18n.getFixedT(language) as TFunction, language).label.replaceAll(/[\u2009\u202f\u00a0]/g, " ");
    // The words are kept apart from a sentence that may run the other way.
    expect(say(searching)).toBe("Searching events for \u2068pizza\u2069");
    expect(say({ ...searching, words: "<b>pizza</b>" })).toBe("Searching events for \u2068<b>pizza</b>\u2069");
    expect(say({ ...searching, words: null })).toBe("Searching events");
    expect(say({ ...searching, words: null, from: "2027-01-08", to: "2027-01-08" })).toBe("Searching events for \u2068Jan 8\u2069");
    expect(say({ ...searching, words: null, from: "2027-01-08", to: "2027-01-10" })).toBe("Searching events for \u2068Jan 8 – 10\u2069");
    // Everything from a day on is not that day alone.
    expect(say({ ...searching, words: null, from: "2027-01-08" })).toBe("Searching events");
    expect(say({ ...searching, listing: "clubs", words: "chess" })).toBe("Searching clubs for \u2068chess\u2069");
    expect(say({ ...searching, listing: "roles" }, "fr")).toBe("Recherche de postes : \u2068pizza\u2069");
    expect(say(found)).toBe("Found 6 events");
    expect(say({ ...found, count: 1, listing: "roles" })).toBe("Found 1 position");
    expect(say({ ...found, count: 2, listing: "clubs" }, "fr")).toBe("2 clubs trouvés");
    expect(say({ ...found, count: 0 })).toBe("Nothing found");
  });
});

test("the bubble is on public pages, and with the arrow only over the events grid", () => {
  for (const pathname of ["/events", "/clubs", "/clubs/12", "/about", "/data-policy", "/administration"]) {
    expect(cornerControls(pathname, "grid"), pathname).toEqual({ backToTop: true, messageBubble: true });
  }
  for (const view of ["map", "calendar"] as const) {
    expect(cornerControls("/events", view), view).toEqual({ backToTop: false, messageBubble: false });
    expect(cornerControls("/clubs", view), view).toEqual({ backToTop: true, messageBubble: true });
  }
});

test("admin pages keep the arrow and have no bubble", () => {
  for (const pathname of ["/admin", "/admin/events"]) {
    expect(cornerControls(pathname, "grid"), pathname).toEqual({ backToTop: true, messageBubble: false });
  }
});
