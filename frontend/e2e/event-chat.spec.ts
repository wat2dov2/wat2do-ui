import { test, type NextFixture } from "next/experimental/testmode/playwright.js";
import { expect, type Page } from "@playwright/test";
import control from "../../backend/controlbox/event_chats.json" with { type: "json" };
import arabic from "../src/features/event-chat/locales/ar.json" with { type: "json" };
import { OTHER_CLUBS_EXECUTIVE } from "./campus-fixture";
import {
  BASE, EVENT, EVENT_PAGE, LONG_MESSAGE, LOOKS, aConversation, box, bubble, card, install, openChat, openKeyboard, panel, picture, said, say, send, withPeople, words,
} from "./event-chat-fixture";
import { Refusal, type ChatServer } from "./event-chat-server";

/*
 * An event's chat in the built site, for the one account that has it while it
 * is closed. Its server runs beside the test and breaks when told to. The
 * pictures it takes are kept with the run, to be looked at.
 */

const servers: ChatServer[] = [];
test.afterEach(async () => { await Promise.all(servers.splice(0).map((server) => server.close())); });

async function begin(server: ChatServer): Promise<string> {
  servers.push(server);
  return server.open();
}

/** The event's own page with its chat on this server. */
async function visit(page: Page, next: NextFixture, server: ChatServer, set: Parameters<typeof install>[3] = {}) {
  const asked = await install(page, next, await begin(server), set);
  await page.goto(EVENT_PAGE);
  return asked;
}

const fill = { count: 24, lines: ["Same here", "See you there", "Is it ok to come late?", "Yes, the doors stay open", "Perfect, thanks!"] };
function manyMessages(server: ChatServer, count = fill.count) {
  for (let index = 0; index < count; index += 1) {
    server.write(index % 3 === 0 ? "priya" : "ben", `${fill.lines[index % fill.lines.length]} (${index + 1})`, { minutesAgo: (count - index) * 7 });
  }
}

for (const { size, device, theme } of LOOKS) {
  test.describe(`An event's chat (${size}, ${theme})`, () => {
    test.use(device);

    test("stands on the event in one height, whatever it holds", async ({ page, next }) => {
      const heights: number[] = [];
      const measure = async () => heights.push((await card(page).boundingBox())!.height);

      const empty = withPeople();
      const address = await begin(empty);
      await install(page, next, address, { theme });
      let answer = () => {};
      const waits = new Promise<void>((resolve) => { answer = resolve; });
      await page.route(/\/api\/event-chats\/\d+$/, async (route) => { await waits; await route.fallback(); });
      await page.goto(EVENT_PAGE);
      await expect(card(page)).toHaveAttribute("aria-busy", "true");
      await card(page).scrollIntoViewIfNeeded();
      await measure();
      await picture(page, "1-loading");
      answer();
      await expect(card(page).getByRole("heading", { name: words.ask })).toBeVisible();
      await measure();
      await picture(page, "1-nobody-wrote-yet");

      aConversation(empty);
      // Position 10 was taken back, which leaves three.
      empty.members.get("ana")!.readPosition = 7;
      await page.reload();
      await expect(card(page).getByText("3 new")).toBeVisible();
      await card(page).scrollIntoViewIfNeeded();
      await measure();
      await picture(page, "1-new-messages");
      expect(new Set(heights.map(Math.round)).size, `heights ${heights.join(", ")}`).toBe(1);
    });

    test("the first message: a question is there to press, and a name is asked for once", async ({ page, next }) => {
      const server = withPeople();
      server.join("ana", null, { suggestedName: "Ana", photoUrl: EVENT.club_logo_url });
      await visit(page, next, server, { theme });
      await openChat(page);
      await expect(panel(page).getByText(words.empty.title)).toBeVisible();
      await picture(page, "2-empty-room");

      await panel(page).getByRole("button", { name: words.questions.alone }).click();
      await expect(box(page)).toHaveValue(words.questions.alone);
      await expect(box(page)).toBeFocused();
      await picture(page, "2-question-pressed");
      await send(page).click();
      await expect(panel(page).getByRole("textbox", { name: words.name.label })).toHaveValue("Ana");
      await picture(page, "2-name");
      await panel(page).getByRole("textbox", { name: words.name.label }).fill("Admin");
      await panel(page).getByRole("button", { name: words.name.saveAndSend }).click();
      await expect(panel(page).getByText(words.name.notAllowed)).toBeVisible();
      await panel(page).getByRole("textbox", { name: words.name.label }).fill("Ana B");
      await panel(page).getByRole("button", { name: words.name.saveAndSend }).click();
      await expect(said(page)).toHaveText([words.questions.alone]);
      await expect(box(page)).toBeFocused();
      await expect(panel(page).getByText(words.empty.title)).toHaveCount(0);
      // The photo stays out unless it was put in.
      expect(server.members.get("ana")!.person).toMatchObject({ name: "Ana B", photo_url: null });
      await picture(page, "2-first-message");
    });

    test("a busy chat opens where the reader left it, and everything in it is there to see", async ({ page, next }) => {
      const server = withPeople();
      manyMessages(server, 70);
      const { alone } = aConversation(server);
      server.members.get("ana")!.readPosition = server.written.findIndex(({ id }) => id === alone);
      await visit(page, next, server, { theme });
      await openChat(page);
      await expect(panel(page).getByText(words.unread, { exact: true })).toBeInViewport();
      await expect(bubble(page, "Me! We can meet")).toBeInViewport();
      await picture(page, "3-opens-at-new");

      await panel(page).getByRole("log").evaluate((log) => log.scrollTo({ top: log.scrollHeight }));
      await expect(bubble(page, "🎉🎉")).toBeInViewport();
      await expect.poll(() => server.members.get("ana")!.readPosition).toBe(server.written.length);
      await picture(page, "3-newest");

      // Further up than was loaded: what is being read stays where it is while older messages come in above.
      await panel(page).getByRole("log").evaluate((log) => log.scrollTo({ top: 1000 }));
      const held = bubble(page, "(50)").first();
      await expect(held).toBeAttached();
      await expect(panel(page).getByRole("button", { name: words.newest })).toBeVisible();
      const before = (await held.boundingBox())!.y;
      server.write("ben", "Written while you read further up");
      await expect(panel(page).getByRole("button", { name: "1 new" })).toBeVisible();
      await page.waitForTimeout(300);
      expect(Math.abs((await held.boundingBox())!.y - before)).toBeLessThan(1);
      await picture(page, "3-further-up");
      await panel(page).getByRole("log").evaluate((log) => log.scrollTo({ top: 0 }));
      await expect(bubble(page, "(1)").first()).toBeAttached();
      await panel(page).getByRole("button", { name: /new|newest/i }).last().click();
      await expect(bubble(page, "Written while you read")).toBeInViewport();
    });

    test("long words, other scripts, links and large emoji keep to their bubble", async ({ page, next }) => {
      const server = withPeople();
      server.write("ben", LONG_MESSAGE, { minutesAgo: 9 });
      server.write("omar", "هل يوجد طعام؟ التفاصيل هنا https://example.com/ar", { minutesAgo: 8 });
      server.write("priya", "今晚有人一个人去吗？我也是第一次参加", { minutesAgo: 7 });
      server.write("ben", "Donaudampfschifffahrtsgesellschaftskapitänsmützenabzeichenverordnungsentwurf".repeat(2), { minutesAgo: 6 });
      server.write("ana", "https://example.com/a/very/long/address/that/does/not/end?with=something&and=more#here", { minutesAgo: 5 });
      server.write("ana", "👍", { minutesAgo: 5 });
      await visit(page, next, server, { theme });
      await openChat(page);
      await picture(page, "4-long-message");
      await panel(page).getByRole("log").evaluate((log) => log.scrollTo({ top: log.scrollHeight }));
      await expect(bubble(page, "👍")).toBeInViewport();
      await picture(page, "4-scripts-and-links");
      await panel(page).getByRole("button", { name: words.message.showAll }).click();
      await expect(panel(page).getByText("that's how I met most of my friends here")).toBeVisible();
      await expect(panel(page).getByRole("link", { name: "https://example.com/ar" })).toHaveAttribute("rel", /nofollow.*noopener/);
      expect(await panel(page).getByRole("log").evaluate((log) => log.scrollWidth - log.clientWidth)).toBe(0);
    });

    test("everything one message can be asked to do", async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      await visit(page, next, server, { theme });
      await openChat(page);
      const menuOf = async (text: string) => {
        // A later one may quote it.
        const line = bubble(page, text).first();
        await line.scrollIntoViewIfNeeded();
        if (size === "laptop") await line.hover();
        await line.getByRole("button", { name: words.message.more }).press("Enter");
        for (const end of ["first", "last"] as const) await expect(page.getByRole("menuitem")[end]()).toBeInViewport({ ratio: 1 });
      };
      const choose = (name: string) => page.getByRole("menuitem", { name, exact: true }).click();

      await menuOf("Me! We can meet");
      await picture(page, "5-menu-theirs");
      await choose("React with ❤️");
      await expect(bubble(page, "Me! We can meet").getByRole("button", { name: "❤️, 1" })).toHaveAttribute("aria-pressed", "true");

      await menuOf("Me! We can meet");
      await choose(words.message.reply);
      await expect(panel(page).getByText("Reply to Ben")).toBeVisible();
      await expect(box(page)).toBeFocused();
      await box(page).fill("Great, see you at the door");
      await picture(page, "5-replying");
      await box(page).press("Enter");
      await expect(bubble(page, "Great, see you at the door")).toContainText("Me! We can meet");

      await menuOf("Look for the yellow jacket");
      await picture(page, "5-menu-mine");
      await choose("Edit");
      await box(page).fill("Look for the yellow raincoat");
      await picture(page, "5-editing");
      await box(page).press("Enter");
      await expect(bubble(page, "yellow raincoat")).toContainText(words.message.edited);

      await menuOf("yellow raincoat");
      await choose("Delete");
      await expect(page.getByText(words.confirm.deleteTitle)).toBeVisible();
      await picture(page, "5-delete");
      await page.getByRole("button", { name: "Delete", exact: true }).click();
      await expect(panel(page).getByText(words.message.deletedByYou)).toBeVisible();

      await menuOf("🎉🎉");
      await choose("Report");
      await panel(page).getByText(words.report.harassment).click();
      await picture(page, "5-report");
      await panel(page).getByRole("button", { name: "Report", exact: true }).click();
      await expect(panel(page).getByText(words.message.reported)).toBeVisible();

      await menuOf("Me! We can meet");
      await choose("Block Ben");
      await expect(page.getByText("Block Ben?")).toBeVisible();
      await page.getByRole("button", { name: words.confirm.block, exact: true }).click();
      await expect(panel(page).getByText(words.message.blocked).first()).toBeVisible();
      await picture(page, "5-blocked");
      await panel(page).getByRole("button", { name: words.settings.title }).click();
      await picture(page, "5-settings");
      await panel(page).getByRole("button", { name: words.settings.unblock }).click();
      await panel(page).getByRole("button", { name: "Back" }).click();
      await expect(bubble(page, "Me! We can meet").first()).toBeVisible();
    });

    test("what is wrong with the connection is said, and what was written waits", async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      await visit(page, next, server, { theme });
      await openChat(page);
      await expect.poll(() => server.listening).toBe(1);

      let letThrough = () => {};
      server.gate = new Promise((resolve) => { letThrough = resolve; });
      await say(page, "On its way");
      await expect(bubble(page, "On its way")).toBeVisible();
      await expect(bubble(page, "On its way").getByRole("img", { name: words.message.sending })).toBeVisible();
      await picture(page, "6-sending");
      letThrough();
      server.gate = null;
      await expect(bubble(page, "On its way").getByRole("img", { name: words.message.sending })).toHaveCount(0);

      server.refusals = [new Refusal(400, "links_too_early")];
      await say(page, "see bit.ly/abc");
      await expect(panel(page).getByText(words.problems.links_too_early)).toBeVisible();
      await picture(page, "6-not-sent");
      await panel(page).getByRole("button", { name: words.message.change }).click();
      await expect(box(page)).toHaveValue("see bit.ly/abc");
      await panel(page).getByRole("button", { name: "Cancel" }).click();
      await panel(page).getByRole("button", { name: "Delete", exact: true }).click();
      await expect(panel(page).getByText(words.problems.links_too_early)).toHaveCount(0);

      server.down = true;
      server.cut();
      await expect(panel(page).getByText(words.status.lost)).toBeVisible();
      await picture(page, "6-connecting-again");
      server.down = false;
      await expect(panel(page).getByText(words.status.lost)).toHaveCount(0);

      await page.context().setOffline(true);
      await expect(panel(page).getByText(words.status.offline)).toBeVisible();
      await say(page, "Written in the tunnel");
      await picture(page, "6-offline");
      await page.context().setOffline(false);
      await expect.poll(() => server.written.map(({ body }) => body)).toContain("Written in the tunnel");
      await expect(panel(page).getByText(words.status.offline)).toHaveCount(0);
    });

    test("what happens to the event and how the hosts run its chat is said", async ({ page, next }) => {
      const server = withPeople({
        moved: { starts_at: EVENT.occurrences[0]!.dtstart_utc, location: "DC 1350" }, slow_seconds: 30,
      });
      aConversation(server);
      await visit(page, next, server, { theme });
      await openChat(page);
      await expect(panel(page).getByText("New place. It was DC 1350.")).toBeVisible();
      await say(page, "Then I can make it");
      await expect(panel(page).getByText(/^Slow mode: you can write again in \d+ s$/)).toBeVisible();
      await box(page).fill("And");
      await expect(send(page)).toBeDisabled();
      await picture(page, "7-moved-and-slow");

      server.changeRoom({ moved: null, cancelled: true, slow_seconds: 0 });
      await expect(panel(page).getByText(words.notice.cancelled)).toBeVisible();
      await picture(page, "7-cancelled");
      server.changeRoom({ cancelled: false, hosts_only: true });
      await expect(panel(page).getByText(words.closed.hosts_only)).toBeVisible();
      await picture(page, "7-hosts-only");
      server.changeRoom({ hosts_only: false });
      await expect(box(page)).toHaveValue("And");
      server.mute("person-ana", true);
      await expect(panel(page).getByText(words.closed.muted)).toBeVisible();
      server.mute("person-ana", false);
      server.changeRoom({ over: true });
      await expect(panel(page).getByText(words.closed.over)).toBeVisible();
      await picture(page, "7-over");
    });

    test("a host runs the chat from its settings, and the team decides about reports", async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      const bad = server.write("ben", "Buy my notes, cheap");
      ["priya", "omar", "host"].forEach((by) => server.report(by, bad));
      server.members.get("ana")!.role = "team";
      await visit(page, next, server, { theme });
      await openChat(page);
      await expect(panel(page).getByText("Reported 3 times")).toBeVisible();
      await panel(page).getByText("Reported 3 times").scrollIntoViewIfNeeded();
      await picture(page, "8-reported");
      await panel(page).getByRole("button", { name: words.message.remove, exact: true }).click();
      const closing = page.getByRole("dialog", { name: words.confirm.removeTitle }).evaluate((dialog) => new Promise<string>((resolve) => {
        new MutationObserver(() => { if (dialog.dataset.state === "closed") resolve(dialog.textContent); }).observe(dialog, { attributes: true, characterData: true, childList: true, subtree: true });
      }));
      await page.getByRole("button", { name: words.confirm.remove, exact: true }).last().click();
      expect(await closing, "it fades out with the words it asked with").toContain(words.confirm.removeTitle);
      await expect(panel(page).getByText(words.message.removed)).toBeVisible();
      await panel(page).getByRole("button", { name: words.settings.title }).click();
      // The server counts both: nobody can write any more, and then it goes.
      const days = control.read_only_after_days + control.delete_after_days;
      await expect(panel(page).getByText(`Messages are deleted ${days} days after the event ends.`)).toBeVisible();
      await panel(page).getByRole("button", { name: "30 s" }).click();
      await panel(page).getByRole("switch", { name: words.settings.hostsOnly }).click();
      await expect.poll(() => server.room).toMatchObject({ slow_seconds: 30, hosts_only: true });
      await picture(page, "8-host-settings");
    });

    test("over an event opened from the list it writes, and closes without closing the event", async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      await install(page, next, await begin(server), { theme });
      await page.goto(`${BASE}/events`);
      await page.getByRole("button", { name: EVENT.title }).or(page.getByRole("link", { name: EVENT.title })).first().click();
      await expect(card(page).getByRole("heading", { name: words.title })).toBeVisible();
      await card(page).scrollIntoViewIfNeeded();
      await picture(page, "0-in-the-event");
      await openChat(page);
      await say(page, "From the list");
      await expect.poll(() => server.written.at(-1)?.body).toBe("From the list");
      await picture(page, "0-over-the-event");
      await bubble(page, "From the list").getByRole("button", { name: words.message.more }).press("Enter");
      await expect(page.getByRole("menuitem", { name: words.message.reply, exact: true })).toBeInViewport({ ratio: 1 });
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
      await panel(page).getByRole("button", { name: "Close" }).click();
      await expect(panel(page)).toHaveCount(0);
      await expect(card(page).getByText("From the list")).toBeVisible();
    });

    test("who sounds in danger is shown where help is", async ({ page, next }) => {
      await visit(page, next, withPeople(), { theme });
      await openChat(page);
      await say(page, "I want to hurt myself");
      await expect(panel(page).getByRole("link", { name: "911" })).toHaveAttribute("href", "tel:911");
      await picture(page, "9-help");
    });
  });
}

test.describe("What a reader has", () => {
  const ana = (server: ChatServer) => server.members.get("ana")!;
  /** Longer than the chat waits before it says what was seen. */
  const aWhile = (page: Page) => page.waitForTimeout(1_200);

  test("is not counted as seen before it was on the screen", async ({ page, next }) => {
    const server = withPeople();
    manyMessages(server, 45);
    ana(server).readPosition = 5;
    await visit(page, next, server);
    await openChat(page);
    await expect(panel(page).getByText(words.unread, { exact: true })).toBeInViewport();
    await expect(panel(page).getByRole("button", { name: "40 new" })).toBeVisible();
    await aWhile(page);
    expect(ana(server).readPosition).toBe(5);
    await panel(page).getByRole("button", { name: "40 new" }).click();
    await expect.poll(() => ana(server).readPosition).toBe(45);

    // Under the settings nobody sees what comes, nor can go there with the keyboard.
    await panel(page).getByRole("button", { name: words.settings.title }).click();
    server.write("ben", "Said under the settings");
    await expect(bubble(page, "Said under the settings")).toBeAttached();
    await expect(panel(page).locator("[inert]").getByRole("log", { includeHidden: true })).toHaveCount(1);
    await aWhile(page);
    expect(ana(server).readPosition).toBe(45);
    await panel(page).getByRole("button", { name: "Back" }).click();
    await expect.poll(() => ana(server).readPosition).toBe(46);
    await expect(panel(page).locator("[inert]")).toHaveCount(0);

    // Nor while another tab is in front: then the chat waits at the first of them.
    await page.evaluate(() => Object.defineProperty(document, "visibilityState", { value: "hidden", configurable: true }));
    for (let index = 1; index <= 30; index += 1) server.write("ben", `While away (${index})`);
    await expect(bubble(page, "While away (30)")).toBeAttached();
    await aWhile(page);
    expect(ana(server).readPosition).toBe(46);
    await page.evaluate(() => {
      Reflect.deleteProperty(document, "visibilityState");
      document.dispatchEvent(new Event("visibilitychange"));
    });
    await expect(bubble(page, "While away (1)")).toBeInViewport();
    await panel(page).getByRole("button", { name: "30 new" }).click();
    await expect.poll(() => ana(server).readPosition).toBe(76);
  });

  test("stays where it is on the screen, whatever changes above it", async ({ page, next }) => {
    const server = withPeople();
    manyMessages(server, 70);
    ana(server).readPosition = 70;
    await visit(page, next, server);
    await openChat(page);
    const held = bubble(page, "(50)");
    await held.evaluate((row) => row.scrollIntoView({ block: "center" }));
    await expect(panel(page).getByRole("button", { name: words.newest })).toBeVisible();
    const top = async () => (await held.boundingBox())!.y;
    await expect.poll(async () => { const first = await top(); await page.waitForTimeout(100); return (await top()) - first; }).toBe(0);
    const before = await top();
    server.react("ben", server.written[24]!.id, "👍");
    await expect(bubble(page, "(25)").getByRole("button", { name: "👍, 1" })).toBeAttached();
    server.edit("ben", server.written[25]!.id, LONG_MESSAGE);
    await expect(bubble(page, "everything I know from last year")).toBeAttached();
    await page.waitForTimeout(200);
    expect(Math.abs((await top()) - before)).toBeLessThan(1);
  });

  test("written but not sent is never written over", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server);
    await openChat(page);
    const choose = async (text: string, name: string) => {
      await bubble(page, text).first().getByRole("button", { name: words.message.more }).press("Enter");
      await page.getByRole("menuitem", { name, exact: true }).click();
      // It fades out, and the next one would stand beside it.
      await expect(page.getByRole("menu")).toHaveCount(0);
    };
    server.refusals = [new Refusal(400, "links_too_early")];
    await say(page, "see bit.ly/abc");
    await expect(panel(page).getByText(words.problems.links_too_early)).toBeVisible();
    await box(page).fill("Half a thought");

    await panel(page).getByRole("button", { name: words.message.change }).click();
    await expect(box(page)).toHaveValue("see bit.ly/abc");
    await panel(page).getByRole("button", { name: "Cancel" }).click();
    await expect(box(page)).toHaveValue("Half a thought");
    await panel(page).getByRole("button", { name: words.message.change }).click();
    await box(page).fill("see the poster");
    await send(page).click();
    await expect.poll(() => server.written.at(-1)?.body).toBe("see the poster");
    await expect(bubble(page, "bit.ly")).toHaveCount(0);
    await expect(box(page)).toHaveValue("Half a thought");

    // From changing one message straight to answering another.
    await choose("Look for the yellow jacket", "Edit");
    await expect(box(page)).toHaveValue("Look for the yellow jacket");
    await choose("Me! We can meet", words.message.reply);
    await expect(panel(page).getByText("Reply to Ben")).toBeVisible();
    await expect(box(page)).toHaveValue("Half a thought");

    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toHaveCount(0);
    await openChat(page);
    await expect(box(page)).toHaveValue("Half a thought");
  });

  test("written before a question was pressed is there again after it", async ({ page, next }) => {
    const server = withPeople();
    await visit(page, next, server);
    await openChat(page);
    await box(page).fill("Is there parking");
    await panel(page).getByRole("button", { name: "Close" }).click();
    await expect(panel(page)).toHaveCount(0);
    await card(page).getByRole("button", { name: words.questions.alone }).click();
    await expect(box(page)).toHaveValue(words.questions.alone);
    await send(page).click();
    await expect.poll(() => server.written.map(({ body }) => body)).toEqual([words.questions.alone]);
    await expect(box(page)).toHaveValue("Is there parking");
  });

  test("is drawn once, and keeps its lines and the focus", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server);
    await openChat(page);
    let letThrough = () => {};
    server.gate = new Promise((resolve) => { letThrough = resolve; });
    const long = "A message of my own that is long enough to need a second and a third line, whatever the width of the panel it is written in turns out to be today, tomorrow or on any other day";
    await say(page, long);
    const mine = bubble(page, long);
    await expect(mine).toBeVisible();
    await mine.evaluate((row) => { row.dataset.drawn = "once"; });
    const before = (await mine.boundingBox())!.height;
    letThrough();
    await expect(mine.getByRole("button", { name: words.message.more })).toBeAttached();
    await expect(mine).toHaveAttribute("data-drawn", "once");
    expect((await mine.boundingBox())!.height).toBe(before);

    await mine.getByRole("button", { name: words.message.more }).press("Enter");
    await page.getByRole("menuitem", { name: "Delete", exact: true }).click();
    await page.getByRole("button", { name: "Delete", exact: true }).click();
    await expect(panel(page).getByText(words.message.deletedByYou)).toBeVisible();
    await expect(panel(page).getByRole("log")).toBeFocused();
  });

  test("outlives an outage of the sign-in, and a sign-in that is over can be made again", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server);
    await openChat(page);
    await expect.poll(() => server.listening).toBe(1);

    /** What the sign-in's own routes answer while every other one has to do without it. */
    let refresh: number | null = 502;
    await page.route(/\/api\/(auth\/refresh|users\/me|event-chats\/)/, (route) => (
      refresh === null ? route.fallback() : route.fulfill({ status: route.request().url().endsWith("/auth/refresh") ? refresh : 401, json: { detail: "Not authenticated" } })
    ));
    server.cut();
    await expect(panel(page).getByText(words.status.lost)).toBeVisible();
    await say(page, "Written meanwhile");
    refresh = null;
    await expect.poll(() => server.written.at(-1)?.body).toBe("Written meanwhile");
    await expect(panel(page).getByText(words.status.lost)).toHaveCount(0);

    refresh = 401;
    server.cut();
    await expect(panel(page).getByText(words.closed.signed_out)).toBeVisible();
    await panel(page).getByRole("button", { name: words.signIn }).click();
    await expect(panel(page)).toHaveCount(0);
    await expect(page.getByRole("dialog")).toBeVisible();
  });
});

test.describe("Two people in one chat", () => {
  /** Two phones, each of its own person, on one server. */
  async function both(page: Page, next: NextFixture, server: ChatServer) {
    const address = await begin(server);
    const other = await page.context().newPage();
    await install(page, next, address);
    await install(other, next, address, { as: "ben" });
    for (const each of [page, other]) {
      await each.goto(EVENT_PAGE);
      await openChat(each);
    }
    await expect.poll(() => server.listening).toBe(2);
    return other;
  }

  test("read each other at once, in one order, and see each other type", async ({ page, next }) => {
    const server = withPeople();
    const other = await both(page, next, server);
    await box(other).pressSequentially("Hi A");
    await expect(panel(page).getByText("Ben is typing")).toBeVisible();
    await box(other).pressSequentially("na");
    await box(other).press("Enter");
    await expect(said(page)).toHaveText(["Hi Ana"]);
    await expect(panel(page).getByText("Ben is typing")).toHaveCount(0);
    for (let index = 1; index <= 5; index += 1) await Promise.all([say(page, `a${index}`), say(other, `b${index}`)]);
    await expect(said(page)).toHaveCount(11);
    await expect(said(other)).toHaveCount(11);
    expect(await said(page).allTextContents()).toEqual(await said(other).allTextContents());
    expect(await said(page).allTextContents()).toEqual(server.written.map(({ body }) => body));
  });

  test("lose and double nothing while the connection is cut in the middle of writing, and the page reloads", async ({ page, next }) => {
    const server = withPeople();
    const other = await both(page, next, server);
    for (let index = 1; index <= 12; index += 1) {
      if (index % 4 === 2) server.lostAnswers += 1;
      if (index === 5) { server.down = true; server.cut(); }
      if (index === 8) server.down = false;
      if (index === 10) server.cut();
      await say(page, `m${index}`);
      await expect(said(page)).toHaveCount(index);
    }
    // The last ones never reached the server before the page goes.
    server.down = true;
    server.cut();
    await say(page, "m13");
    await page.reload();
    server.down = false;
    await expect.poll(() => server.written.map(({ body }) => body), { timeout: 15_000 }).toEqual(Array.from({ length: 13 }, (_, index) => `m${index + 1}`));
    await expect(said(other)).toHaveText(Array.from({ length: 13 }, (_, index) => `m${index + 1}`));
  });
});

test.describe("On a phone", () => {
  test.use(LOOKS[0]!.device);

  test("the chat takes what the keyboard leaves, and a held message opens its menu", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    server.members.get("ana")!.readPosition = server.written.length;
    await visit(page, next, server);
    await openChat(page);
    // No keyboard comes up by itself over what there is to read.
    await expect(box(page)).not.toBeFocused();
    await box(page).tap();
    await openKeyboard(page, 500);
    await expect.poll(async () => { const edge = (await panel(page).boundingBox())!; return Math.round(edge.y + edge.height); }).toBe(500);
    await expect(bubble(page, "🎉🎉")).toBeInViewport();
    await picture(page, "keyboard");
    await openKeyboard(page, 844);
    await expect.poll(async () => { const edge = (await panel(page).boundingBox())!; return Math.round(edge.y + edge.height); }).toBe(844);

    const touch = await page.context().newCDPSession(page);
    /** Holds a finger on it, lets go, and says where the message and its menu then are. */
    async function hold(text: string) {
      const held = bubble(page, text).locator("p[dir=auto]");
      const { x, y } = (await held.boundingBox())!;
      await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [{ x: x + 20, y: Math.max(y, 120) + 10 }] });
      await expect(page.getByRole("menu")).toBeVisible();
      await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
      await page.waitForTimeout(300);
      await expect(page.getByRole("menu")).toBeVisible();
      return { message: (await held.boundingBox())!, menu: (await page.getByRole("menu").boundingBox())! };
    }
    const { message, menu } = await hold("I'm in too");
    expect(menu.y >= message.y + message.height || menu.y + menu.height <= message.y, "what the menu is about stays in sight").toBe(true);
    await picture(page, "held-message");
    await page.keyboard.press("Escape");
    await expect(page.getByRole("menu")).toHaveCount(0);

    server.write("ben", Array.from({ length: 40 }, (_, line) => `Line ${line + 1}`).join("\n"));
    await bubble(page, "Line 1").getByRole("button", { name: words.message.showAll }).click();
    // Near the top of the screen, and with little more than its first line in sight.
    for (const top of [200, 700]) {
      const { y } = (await bubble(page, "Line 40").locator("p[dir=auto]").boundingBox())!;
      await panel(page).getByRole("log").evaluate((log, by) => log.scrollBy(0, by), y - top);
      const long = await hold("Line 40");
      expect(long.message.height).toBeGreaterThan(700);
      expect(Math.round(long.message.y)).toBe(top);
      expect(long.menu.y).toBeGreaterThanOrEqual(0);
      expect(long.menu.y + long.menu.height).toBeLessThanOrEqual(844);
      expect(long.menu.height, "none of it is cut off").toBeCloseTo(menu.height, 0);
      await picture(page, `held-long-message-${top}`);
      await page.keyboard.press("Escape");
      await expect(page.getByRole("menu")).toHaveCount(0);
    }
  });

  test("right to left, the whole chat turns around", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server, { language: "ar" });
    await expect(card(page).getByText(arabic.eventChat.title)).toBeVisible();
    await openChatIn(page);
    await picture(page, "arabic");
    const mine = (await bubble(page, "I'm in too").locator("p[dir=auto]").boundingBox())!;
    const theirs = (await bubble(page, "Me! We can meet").locator("p[dir=auto]").boundingBox())!;
    expect(mine.x).toBeLessThan(theirs.x);
  });
});

const openChatIn = async (page: Page) => {
  await card(page).getByRole("button").last().click();
  await expect(page.getByRole("log")).toBeVisible();
};

test.describe("For who uses no mouse, or wants less motion", () => {
  test("the keyboard alone opens it, writes, and comes back to where it was", async ({ page, next }) => {
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server);
    const opener = card(page).getByRole("button").last();
    await opener.focus();
    await page.keyboard.press("Enter");
    await expect(box(page)).toBeFocused();
    await page.keyboard.type("Typed");
    await page.keyboard.press("Enter");
    await expect(bubble(page, "Typed")).toBeVisible();
    await page.keyboard.press("Escape");
    await expect(panel(page)).toHaveCount(0);
    await expect(opener).toBeFocused();
    await expect(card(page).getByText("Typed")).toBeVisible();
  });

  test("nothing slides or pulses with reduced motion", async ({ page, next }) => {
    await page.emulateMedia({ reducedMotion: "reduce" });
    const server = withPeople();
    aConversation(server);
    await visit(page, next, server);
    await openChat(page);
    await expect.poll(() => server.listening).toBe(1);
    server.typing("ben");
    await expect(panel(page).getByText("Ben is typing")).toBeVisible();
    server.write("priya", "New line");
    await expect(bubble(page, "New line")).toBeVisible();
    expect(await page.evaluate(() => {
      const moves = (transform: unknown) => {
        try { return !new DOMMatrix(String(transform)).isIdentity; } catch { return true; }
      };
      return document.getAnimations()
        .filter(({ effect }) => (effect as KeyframeEffect).getKeyframes().some((frame) => ("transform" in frame && moves(frame.transform)) || "translate" in frame || "scale" in frame))
        .map((animation) => `${(animation as CSSAnimation).animationName} on ${((animation.effect as KeyframeEffect).target as HTMLElement).outerHTML.slice(0, 200)}`);
    })).toEqual([]);
  });
});

test.describe("For everybody else, while it is closed", () => {
  for (const [who, set] of [
    ["somebody signed out", { visitor: null }],
    ["another account", { visitor: OTHER_CLUBS_EXECUTIVE, isPreview: false }],
  ] as const) {
    test(`${who} sees no trace of it and asks for nothing`, async ({ page, next }) => {
      const server = withPeople();
      aConversation(server);
      const asked = await visit(page, next, server, set);
      await expect(page.getByRole("heading", { name: EVENT.title }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(card(page)).toHaveCount(0);
      await expect(page.getByText(words.ask)).toHaveCount(0);
      await page.goto(`${BASE}/events`);
      await page.getByRole("button", { name: EVENT.title }).or(page.getByRole("link", { name: EVENT.title })).first().click();
      await expect(page.getByRole("dialog")).toBeVisible();
      await page.waitForLoadState("networkidle");
      await expect(card(page)).toHaveCount(0);
      expect(asked).toEqual([]);
      expect(server.asked).toEqual([]);
    });
  }
});
