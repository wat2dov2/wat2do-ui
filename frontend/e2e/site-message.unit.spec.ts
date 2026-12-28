import { expect, test } from "@playwright/test";
import siteMessages from "../../backend/controlbox/site_messages.json" with { type: "json" };
import { cornerControls } from "../src/app/cornerControls";
import { buildSiteMessage } from "../src/features/contact/lib/siteMessage";

const page = { hostname: "uwaterloo.wat2do.io", pathname: "/events" };

test("a message is trimmed and names its page and school", () => {
  expect(buildSiteMessage({ body: "  instagram.com/p/abc\n", email: " me@example.com " }, page)).toEqual({
    body: "instagram.com/p/abc",
    page_path: "/events",
    school: "uwaterloo",
    email: "me@example.com",
  });
});

test("a message without an email or a school's site leaves them out", () => {
  expect(buildSiteMessage({ body: "Hi", email: " " }, { hostname: "wat2do.io", pathname: "/schools" })).toEqual({
    body: "Hi",
    page_path: "/schools",
  });
});

test("nothing but spaces is not a message", () => {
  expect(buildSiteMessage({ body: " \n ", email: "me@example.com" }, page)).toBeNull();
});

test("a long address never keeps a message from being sent", () => {
  const message = buildSiteMessage({ body: "Hi", email: "" }, { ...page, pathname: `/${"x".repeat(5000)}` });
  expect(message?.page_path).toHaveLength(siteMessages.maximum_page_path_length);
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
