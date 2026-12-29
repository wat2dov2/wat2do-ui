import { expect, test } from "@playwright/test";
import siteMessages from "../../backend/controlbox/site_messages.json" with { type: "json" };
import { cornerControls } from "../src/app/cornerControls";
import { solveProofOfWork } from "../src/features/contact/lib/proofOfWork";
import { buildSiteMessage } from "../src/features/contact/lib/siteMessage";
import challenge from "./site-message-challenge.json" with { type: "json" };

const conversationId = "0b9f6a52-5d0c-4a39-9d8e-0c3a4f1d2e6b";
const page = { hostname: "uwaterloo.wat2do.io", pathname: "/events" };

test("a message is trimmed and names its page and school", () => {
  expect(buildSiteMessage({ conversationId, body: "  instagram.com/p/abc\n", email: " me@example.com " }, page)).toEqual({
    conversation_id: conversationId,
    body: "instagram.com/p/abc",
    page_path: "/events",
    school: "uwaterloo",
    email: "me@example.com",
  });
});

test("a message without an email or a school's site leaves them out", () => {
  expect(buildSiteMessage({ conversationId, body: "Hi", email: " " }, { hostname: "wat2do.io", pathname: "/schools" })).toEqual({
    conversation_id: conversationId,
    body: "Hi",
    page_path: "/schools",
  });
});

test("nothing but spaces is not a message", () => {
  expect(buildSiteMessage({ conversationId, body: " \n ", email: "me@example.com" }, page)).toBeNull();
});

test("a long address never keeps a message from being sent", () => {
  const message = buildSiteMessage({ conversationId, body: "Hi", email: "" }, { ...page, pathname: `/${"x".repeat(5000)}` });
  expect(message?.page_path).toHaveLength(siteMessages.maximum_page_path_length);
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
