import { test } from "next/experimental/testmode/playwright.js";
import { expect } from "@playwright/test";
import { OTHER_CLUBS_EXECUTIVE } from "./campus-fixture";
import { EVENT_PAGE, LOOKS, aConversation, card, install, panel, picture, said, withPeople, words } from "./event-chat-fixture";

/*
 * Event chats in a site built with `open` in `event_chats.json` set to true:
 * what somebody signed out has of them, and how they get in. Only for that
 * build; `event-chat.spec.ts` has the site as it is while they are closed.
 */

for (const { size, device, theme } of LOOKS) {
  test.describe(`An open event chat (${size}, ${theme})`, () => {
    test.use(device);

    test("somebody signed out sees that there is one, and is in it once they signed in", async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      const address = await server.open();
      try {
        await install(page, next, address, { as: "nobody", visitor: null, theme });
        await page.goto(EVENT_PAGE);
        await expect(card(page).getByRole("heading", { name: words.title })).toBeVisible();
        await expect(card(page)).toContainText(String(server.written.length));
        // How much was written, and none of it.
        await expect(card(page)).not.toContainText("front door");
        await card(page).scrollIntoViewIfNeeded();
        await picture(page, "signed-out");
        await card(page).getByRole("button", { name: words.signInToRead }).click();
        await expect(page.getByRole("dialog")).toBeVisible();
        await expect(panel(page)).toHaveCount(0);
        await picture(page, "asked-to-sign-in");

        // Any account, back from an emailed link in a tab of its own.
        const back = await page.context().newPage();
        await install(back, next, address, { visitor: OTHER_CLUBS_EXECUTIVE, isPreview: false, theme });
        await back.goto(EVENT_PAGE);
        await expect(panel(back)).toBeVisible();
        await expect(said(back).last()).toHaveText("Of course, bring as many as you like");
      } finally {
        await server.close();
      }
    });
  });
}
