import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";

import { maySkipSignIn } from "../src/features/auth/lib/skipSignIn";

const ALLOWED = createHash("sha256").update("preview@example.com").digest("hex");

test("only the allowed address may skip sign-in, however it is typed", async () => {
  expect(await maySkipSignIn("preview@example.com", ALLOWED)).toBe(true);
  expect(await maySkipSignIn(" Preview@Example.com ", ALLOWED)).toBe(true);
  for (const email of ["", "preview", "preview@example.co", "someone@example.com"]) {
    expect(await maySkipSignIn(email, ALLOWED)).toBe(false);
  }
});

test("another address is refused by the site's own rule", async () => {
  expect(await maySkipSignIn("someone@example.com")).toBe(false);
  expect(await maySkipSignIn("")).toBe(false);
});
