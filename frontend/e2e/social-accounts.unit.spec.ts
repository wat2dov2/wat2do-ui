import { expect, test } from "@playwright/test";
import {
  accountStatusState,
  engagement,
  followerChange,
  needsAttention,
  notificationsQuiet,
  restrictedAreas,
  sortAccounts,
  sortPosts,
  type SocialAccount,
  type SocialPost,
} from "../src/features/admin/lib/socialAccounts";

const NOW = Date.parse("2026-10-24T12:00:00Z");

function account(key: string, overrides: Partial<SocialAccount> = {}): SocialAccount {
  return {
    account_key: key,
    username: `wat2do.${key}`,
    followers_count: 1000,
    requires_reauthorization: false,
    token_expires_at: "2026-12-11T00:00:00Z",
    followers_history: [],
    posts: [],
    ...overrides,
  };
}

function post(id: string, likes: number | null, comments: number | null, postedAt: string): SocialPost {
  return { media_id: id, media_type: "IMAGE", permalink: `https://www.instagram.com/p/${id}/`, posted_at: postedAt, like_count: likes, comments_count: comments, account_key: "a", username: "wat2do.a" };
}

test("follower change needs two days and counts from the oldest one", () => {
  expect(followerChange(account("a", { followers_history: [{ captured_on: "2026-10-24", followers_count: 1000 }] }))).toBeNull();
  expect(followerChange(account("a", {
    followers_history: [
      { captured_on: "2026-10-20", followers_count: 950 },
      { captured_on: "2026-10-24", followers_count: 1000 },
    ],
  }))).toEqual({ value: 50, since: "2026-10-20" });
});

test("engagement averages known counts and compares them to followers", () => {
  const stats = engagement(account("a", { posts: [post("1", 40, 2, "2026-10-23T00:00:00Z"), post("2", null, 4, "2026-10-22T00:00:00Z")] }));
  expect(stats).toEqual({ likes: 40, comments: 3, rate: 0.043 });
  expect(engagement(account("a")).rate).toBeNull();
});

test("tokens near expiry or needing reauthorization need attention", () => {
  expect(needsAttention(account("a"), NOW)).toBe(false);
  expect(needsAttention(account("a", { token_expires_at: "2026-10-28T00:00:00Z" }), NOW)).toBe(true);
  expect(needsAttention(account("a", { requires_reauthorization: true }), NOW)).toBe(true);
});

test("accounts with no notification for over 36 hours, or none ever, are quiet", () => {
  // NOW is 2026-10-24 12:00 UTC.
  expect(notificationsQuiet(account("a", { last_notification_at: "2026-10-24T00:00:00Z" }), NOW, true)).toBe(false);
  expect(notificationsQuiet(account("a", { last_notification_at: "2026-10-23T00:30:00Z" }), NOW, true)).toBe(false);
  expect(notificationsQuiet(account("a", { last_notification_at: "2026-10-22T23:00:00Z" }), NOW, true)).toBe(true);
  expect(notificationsQuiet(account("a"), NOW, true)).toBe(true);
});

test("no account is quiet while digests are off and post alerts are not recorded", () => {
  expect(notificationsQuiet(account("a"), NOW, false)).toBe(false);
  expect(notificationsQuiet(account("a", { last_notification_at: "2026-10-01T00:00:00Z" }), NOW, false)).toBe(false);
});

test("the newest Account Status read says clear, restricted or unclear until it is too old", () => {
  // NOW is 2026-10-24 12:00 UTC; a read lasts 36 hours.
  const read = (status: "clear" | "restricted" | "unknown", checkedAt: string) => account("a", {
    account_status: {
      checked_at: checkedAt,
      status,
      headline: "",
      summary: "",
      items: [
        { name: "Features", state: status === "restricted" ? "warning" : "ok" },
        { name: "Content and message removals", state: "ok" },
      ],
    },
  });
  expect(accountStatusState(account("a"), NOW)).toBeNull();
  expect(accountStatusState(read("clear", "2026-10-24T10:00:00Z"), NOW)).toBe("clear");
  expect(accountStatusState(read("unknown", "2026-10-24T10:00:00Z"), NOW)).toBe("unknown");
  expect(accountStatusState(read("clear", "2026-10-22T10:00:00Z"), NOW)).toBe("stale");
  // A restriction stays shown, however old its read.
  expect(accountStatusState(read("restricted", "2026-10-20T10:00:00Z"), NOW)).toBe("restricted");
  expect(restrictedAreas(read("restricted", "2026-10-24T10:00:00Z"))).toEqual(["Features"]);
  expect(restrictedAreas(account("a"))).toEqual([]);
});

test("sorts put the strongest account and post first, unknowns last", () => {
  const unread = account("unread", { followers_count: null });
  const big = account("big", { followers_count: 5000 });
  expect(sortAccounts([unread, account("small"), big], "followers").map(item => item.account_key)).toEqual(["big", "small", "unread"]);
  const posts = [post("old", 90, 0, "2026-10-01T00:00:00Z"), post("new", 10, 5, "2026-10-23T00:00:00Z")];
  expect(sortPosts(posts, "newest").map(item => item.media_id)).toEqual(["new", "old"]);
  expect(sortPosts(posts, "likes").map(item => item.media_id)).toEqual(["old", "new"]);
});
