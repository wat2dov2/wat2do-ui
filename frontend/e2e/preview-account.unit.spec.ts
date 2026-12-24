import { expect, test } from "@playwright/test";
import { createHash } from "node:crypto";

import { isPreviewAccount } from "../src/features/auth/lib/previewAccount";

const ALLOWED = createHash("sha256").update("preview@example.com").digest("hex");

test("only the allowed address is the preview account, however it is typed", async () => {
  expect(await isPreviewAccount("preview@example.com", ALLOWED)).toBe(true);
  expect(await isPreviewAccount(" Preview@Example.com ", ALLOWED)).toBe(true);
  for (const email of ["", "preview", "preview@example.co", "someone@example.com"]) {
    expect(await isPreviewAccount(email, ALLOWED)).toBe(false);
  }
});

test("another address is refused by the site's own rule", async () => {
  expect(await isPreviewAccount("someone@example.com")).toBe(false);
  expect(await isPreviewAccount("")).toBe(false);
});
