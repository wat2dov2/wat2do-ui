import { test, type NextFixture } from "next/experimental/testmode/playwright.js";
import { expect, type BrowserContext, type Locator, type Page } from "@playwright/test";
import { EVENTS, EXECUTIVE, type Visitor } from "./campus-fixture";
import { EVENT, EVENT_PAGE, LOOKS, box, bubble, card, install, panel, send, words } from "./event-chat-fixture";
import { ChatServer, Refusal } from "./event-chat-server";
import { Take, glide, hold, showTouches, tap, type } from "../film/recorder";

/* The film of an event's chat: every chapter is played on the built site, by made-up people. */

// A page is filmed in the pixels its browser was started with, whatever a test makes it believe.
test.use({ launchOptions: { args: ["--force-device-scale-factor=2"] }, timezoneId: "America/Toronto" });
EVENTS.forEach((event, index) => { event.club = `Test Club ${index + 1}`; });
Object.assign(EVENT, {
  title: "Board Games Night", club: "Test Club", location: "SLC 2105",
  description: "Bring a friend, or come alone and we find you a table.\nNo experience needed.",
});
const PEOPLE: Record<string, Visitor> = Object.fromEntries([["ana", "Ana"], ["ben", "Ben"], ["omar", "عمر"], ["host", "Test Club"]]
  .map(([id, name]) => [id, { ...EXECUTIVE, club: null, email: `${id}@example.com`, name }]));

let poster: Buffer | null = null;
/** The event and who is signed in, as the film needs them. */
async function put(page: Page, next: NextFixture, address: string, { as = "ana", ...set }: Parameters<typeof install>[3] = {}) {
  if (!poster) {
    const easel = await page.context().newPage();
    await easel.setViewportSize({ width: 540, height: 540 });
    await easel.goto("about:blank");
    await easel.setContent(`<body style="margin:0;background:#f2b632"><svg width="540" height="540" viewBox="0 0 540 540" font-family="Arial Black,Liberation Sans,sans-serif" font-weight="900" fill="#1d2b53">
      <text x="40" y="118" font-size="86" letter-spacing="-3">Board</text><text x="40" y="204" font-size="86" letter-spacing="-3">Games</text><text x="40" y="290" font-size="86" letter-spacing="-3">Night</text>
      <g transform="rotate(-12 200 430)"><rect x="130" y="360" width="130" height="130" rx="24" fill="#fff"/><circle cx="163" cy="393" r="12"/><circle cx="195" cy="425" r="12"/><circle cx="227" cy="457" r="12"/></g>
      <g transform="rotate(14 380 400)"><rect x="310" y="330" width="150" height="150" rx="28" fill="#d6402b"/><g fill="#fff"><circle cx="350" cy="370" r="14"/><circle cx="420" cy="370" r="14"/><circle cx="350" cy="440" r="14"/><circle cx="420" cy="440" r="14"/></g></g></svg>`);
    poster = await easel.screenshot();
    await easel.close();
  }
  const asked = await install(page, next, address, { as, visitor: PEOPLE[as], ...set });
  await page.route(`**/${new URL(EVENT.source_image_url).pathname.split("/").at(-1)}*`, (route) => route.fulfill({ contentType: "image/png", body: poster! }));
  return asked;
}

const servers: ChatServer[] = [];
const phones: BrowserContext[] = [];
test.afterEach(async () => {
  await Promise.all(servers.splice(0).map((server) => server.close()));
  await Promise.all(phones.splice(0).map((phone) => phone.close()));
});

/** A phone with a sign-in of its own, on the same test's answers. */
async function anotherPhone(page: Page, next: NextFixture): Promise<Page> {
  const phone = await page.context().browser()!.newContext({ ...LOOKS[0]!.device, deviceScaleFactor: 2, timezoneId: "America/Toronto" });
  phones.push(phone);
  const { testId, worker } = next as unknown as { testId: string; worker: { proxyPort: number } };
  await phone.route("**", (route) => route.continue({ headers: { ...route.request().headers(), "Next-Test-Proxy-Port": String(worker.proxyPort), "Next-Test-Data": testId } }));
  return phone.newPage();
}
test.beforeEach(() => test.setTimeout(90_000));

function people(room?: ConstructorParameters<typeof ChatServer>[0]): ChatServer {
  const server = new ChatServer(room);
  server.join("ana", "Ana");
  server.join("ben", "Ben");
  server.join("priya", "Priya");
  server.join("omar", "عمر");
  server.join("max", "Max");
  server.join("host", EVENT.club, { role: "host", photoUrl: EVENT.club_logo_url });
  servers.push(server);
  return server;
}

/** What was said in the chapters before. */
function before(server: ChatServer) {
  const ago = (minutesAgo: number) => ({ minutesAgo });
  server.write("ana", "Anyone going alone?", ago(64));
  server.write("ana", "I don't know anybody there yet", ago(63));
  server.write("ben", "Me! We can meet at the front door at 5:50", ago(61));
  server.write("ana", "Perfect", ago(60));
}

const seen = (server: ChatServer, ...who: string[]) => who.forEach((id) => { server.members.get(id)!.readPosition = server.written.length; });

/** Two phones on the event, each of its own person. */
async function two(page: Page, next: NextFixture, server: ChatServer, right: string, open: readonly ("left" | "right")[] = ["left", "right"]) {
  const address = await server.open();
  const other = await anotherPhone(page, next);
  for (const [each, as, side] of [[page, "ana", "left"], [other, right, "right"]] as const) {
    await put(each, next, address, { as });
    await showTouches(each);
    await each.goto(EVENT_PAGE);
    await expect(card(each).getByRole("heading").first()).toBeVisible();
    if (open.includes(side)) await openIt(each);
  }
  await page.waitForTimeout(500);
  return other;
}

async function openIt(page: Page) {
  await card(page).getByRole("button").last().click();
  await expect(panel(page).getByRole("log")).toBeVisible();
}

const lineOf = (page: Page, text: string) => bubble(page, text).last().locator("p[dir=auto]").last();
const item = (page: Page, name: string) => page.getByRole("menuitem", { name, exact: true });
const button = (page: Page, name: string) => panel(page).getByRole("button", { name, exact: true });
const bring = (target: Locator) => target.evaluate((node) => node.scrollIntoView({ behavior: "smooth", block: "center" }));
/** What the keyboard would do: the box is written in and its button pressed. */
async function write(page: Page, text: string, seconds: number) {
  await box(page).focus();
  await type(page, text, seconds);
  await page.waitForTimeout(120);
  await tap(page, send(page));
}

test.describe("phones", () => {
  test.use({ ...LOOKS[0]!.device, deviceScaleFactor: 2 });

  test("one", async ({ page, next }) => {
    const take = new Take("one");
    const other = await two(page, next, people(), "ben", []);
    await take.begin({ left: page, right: other });
    await take.at("hook", 1.1);
    await Promise.all([bring(card(page)), bring(card(other))]);
    await take.end();
  });

  test("first", async ({ page, next }) => {
    const take = new Take("first");
    const server = people();
    server.join("ana", null);
    const other = await two(page, next, server, "ben", []);
    await Promise.all([card(page), card(other)].map((each) => each.evaluate((node) => node.scrollIntoView({ block: "center" }))));
    await page.waitForTimeout(300);
    await take.begin({ left: page, right: other });
    await take.at("ask", 1.9);
    await tap(page, card(page).getByRole("button", { name: words.questions.alone }));
    await take.at("ask", 3.0);
    await tap(other, card(other).getByRole("button").last());
    await take.at("ask", 4.2);
    await tap(page, send(page));
    const name = panel(page).getByRole("textbox", { name: words.name.label });
    await expect(name).toBeVisible();
    await take.at("name", 1.3);
    await name.focus();
    await type(page, "Ana", 0.5);
    await take.at("name", 4.4);
    await tap(page, button(page, words.name.saveAndSend));
    await expect(bubble(other, words.questions.alone)).toBeVisible();
    await take.end();
  });

  test("live", async ({ page, next }) => {
    const take = new Take("live");
    const server = people();
    server.write("ana", "Anyone going alone?", { minutesAgo: 1 });
    seen(server, "ana", "ben");
    const other = await two(page, next, server, "ben");
    await take.begin({ left: page, right: other });
    await take.at("typing", 0.3);
    await write(page, "I don't know anybody there yet", 2.6);
    await take.at("typing", 4.6);
    await write(other, "Me! We can meet at the front door at 5:50", 2.9);
    await take.at("speed", 4.0);
    await write(page, "Perfect", 0.7);
    await take.at("speed", 5.8);
    await write(other, "See you tomorrow!", 1.2);
    await take.end();
  });

  test("hold", async ({ page, next }) => {
    const take = new Take("hold");
    const server = people();
    before(server);
    server.write("ana", "Look for the yellow jacket", { minutesAgo: 58 });
    server.write("ana", "asdf", { minutesAgo: 57 });
    seen(server, "ana", "ben");
    const other = await two(page, next, server, "ben");
    await take.begin({ left: page, right: other });
    await take.at("react", 0.1);
    await hold(other, lineOf(other, "I don't know anybody"));
    await take.at("react", 1.5);
    await tap(other, item(other, "React with 🙋"));
    await take.at("react", 2.3);
    await hold(other, lineOf(other, "Look for the yellow"));
    await take.at("react", 3.4);
    await tap(other, item(other, words.message.reply));
    await expect(panel(other).getByText("Reply to Ana")).toBeVisible();
    await write(other, "Easy to spot!", 0.9);
    await take.at("mine", 0.1);
    await hold(page, lineOf(page, "asdf"));
    await take.at("mine", 1.2);
    await tap(page, item(page, "Delete"));
    await take.at("mine", 2.3);
    await tap(page, page.getByRole("button", { name: "Delete", exact: true }).last());
    await expect(panel(page).getByText(words.message.deletedByYou)).toBeVisible();
    await take.at("mine", 3.3);
    await hold(page, bubble(page, "Look for the yellow").first().locator("p[dir=auto]").last());
    await take.at("mine", 4.3);
    await tap(page, item(page, "Edit"));
    await take.at("mine", 4.7);
    await box(page).fill("Look for the yellow raincoat");
    await take.at("mine", 5.7);
    await tap(page, button(page, words.compose.save));
    await expect(bubble(other, "yellow raincoat").first()).toBeVisible();
    await take.end();
  });

  test("host", async ({ page, next }) => {
    const take = new Take("host");
    const server = people();
    before(server);
    server.write("ana", "Is there food?", { minutesAgo: 30 });
    seen(server, "ana", "host");
    const other = await two(page, next, server, "host");
    await take.begin({ left: page, right: other });
    await take.at("badge", 0.1);
    await write(other, "Yes! Pizza from 6, there's a vegan one too 🍕", 2.1);
    await take.end();
  });

  test("back", async ({ page, next }) => {
    const take = new Take("back");
    const server = people();
    const lines = ["Same here", "See you there", "Is it ok to come late?", "Yes, the doors stay open", "Perfect, thanks!", "Do I need my student card?", "I'd bring it, just in case", "Which bus do you take?", "The 201, it stops right there"];
    for (let index = 0; index < 27; index += 1) server.write(["priya", "ben", "omar"][index % 3]!, lines[index % lines.length]!, { minutesAgo: 400 - index * 9 });
    server.write("ana", "See you all tomorrow", { minutesAgo: 120 });
    seen(server, "ana");
    server.write("priya", "Who else is coming from residence?", { minutesAgo: 44 });
    server.write("omar", "أنا! نلتقي عند الباب", { minutesAgo: 41 });
    server.write("priya", "Great, 5:30 at the bus stop", { minutesAgo: 40 });
    server.write("host", "We opened a second room, so there's space for everyone", { minutesAgo: 22 });
    server.write("priya", "🎉🎉", { minutesAgo: 20 });
    seen(server, "ben");
    const other = await two(page, next, server, "ben", ["right"]);
    await card(page).evaluate((node) => node.scrollIntoView({ block: "center" }));
    await page.waitForTimeout(300);
    await take.begin({ left: page, right: other });
    await take.at("away", 0.5);
    await tap(page, card(page).getByRole("button").last());
    await expect(panel(page).getByText(words.unread, { exact: true })).toBeInViewport();
    await take.at("up", -0.9);
    await glide(panel(page).getByRole("log"), -900, 0.9);
    await take.at("up", 0.4);
    await write(other, "I'm at the front already", 1.1);
    await expect(panel(page).getByRole("button", { name: /\d new/ })).toBeVisible();
    await take.at("up", 3.3);
    await tap(page, panel(page).getByRole("button", { name: /\d new/ }));
    await take.end();
  });

  test("signal", async ({ page, next }) => {
    const take = new Take("signal");
    const server = people();
    before(server);
    seen(server, "ana", "ben");
    const other = await two(page, next, server, "ben");
    const radio = await page.context().newCDPSession(page);
    await radio.send("Network.enable");
    const offline = (isOffline: boolean) => radio.send("Network.emulateNetworkConditions", { offline: isOffline, latency: 0, downloadThroughput: -1, uploadThroughput: -1 });
    await take.begin({ left: page, right: other });
    await take.at("off", 0.1);
    await offline(true);
    await expect(panel(page).getByText(words.status.offline)).toBeVisible();
    await take.at("off", 0.7);
    await write(page, "On the bus, be there in ten", 1.4);
    await take.at("off", 4.0);
    await offline(false);
    await expect(bubble(other, "On the bus")).toBeVisible();
    await take.at("cut", 0.1);
    const lines: [Page, string][] = [
      [other, "Ok!"], [page, "Which door again?"], [other, "The front one"], [page, "Left or right side?"], [other, "Left"], [page, "Is there a line?"],
      [other, "A short one"], [page, "Save me a spot"], [other, "Done"], [page, "I can see you"],
    ];
    for (const [index, [who, text]] of lines.entries()) {
      await take.at("cut", 0.1 + index * 0.66);
      if (index === 2 || index === 6) { server.down = true; server.cut(); }
      if (index === 4 || index === 8) server.down = false;
      if (index === 5) server.lostAnswers += 1;
      await box(who).fill(text);
      await tap(who, send(who));
    }
    await expect.poll(() => server.written.length).toBe(4 + 1 + lines.length);
    expect(new Set(server.written.map(({ id }) => id)).size).toBe(server.written.length);
    await take.end();
  });

  test("safe", async ({ page, next }) => {
    const take = new Take("safe");
    const server = people();
    before(server);
    server.write("max", "You're all losers", { minutesAgo: 9 });
    const spam = server.write("max", "Buy my notes, cheap", { minutesAgo: 8 });
    server.write("priya", "See you all tomorrow", { minutesAgo: 6 });
    seen(server, "ana", "ben");
    const other = await two(page, next, server, "ben");
    await take.begin({ left: page, right: other });
    await take.at("report", 0.1);
    await hold(page, lineOf(page, "Buy my notes"));
    await take.at("report", 1.1);
    await tap(page, item(page, "Report"));
    await take.at("report", 2.0);
    await tap(page, panel(page).getByText(words.report.spam));
    await take.at("report", 2.7);
    await tap(page, button(page, "Report"));
    await expect(panel(page).getByText(words.message.reported)).toBeVisible();
    await take.at("report", 3.9);
    server.report("priya", spam);
    server.report("omar", spam);
    await expect(panel(other).getByText(words.message.held)).toBeVisible();
    await take.at("block", -0.1);
    await hold(page, lineOf(page, "You're all losers"));
    await take.at("block", 1.2);
    await tap(page, item(page, "Block Max"));
    await take.at("block", 2.6);
    await tap(page, page.getByRole("button", { name: words.confirm.block, exact: true }).last());
    await expect(panel(page).getByText(words.message.blocked).first()).toBeVisible();
    await take.at("link", -0.7);
    server.refusals = [new Refusal(400, "links_too_early")];
    await write(other, "see bit.ly/abc", 0.9);
    await expect(panel(other).getByText(words.problems.links_too_early)).toBeVisible();
    await take.at("help", -0.6);
    await write(other, "I want to hurt myself", 1.3);
    await expect(panel(other).getByText(words.help.title)).toBeVisible();
    await take.end();
  });

  test("run", async ({ page, next }) => {
    const take = new Take("run");
    const server = people();
    before(server);
    server.write("max", "Buy my notes, cheap", { minutesAgo: 8 });
    seen(server, "ana", "host");
    const other = await two(page, next, server, "host");
    await take.begin({ left: page, right: other });
    await take.at("slow", -0.1);
    await tap(other, button(other, words.settings.title));
    await take.at("slow", 1.0);
    await tap(other, button(other, "30 s"));
    await write(page, "Can I come late?", 0.5);
    await take.at("slow", 2.5);
    await tap(other, panel(other).getByRole("switch", { name: words.settings.hostsOnly }));
    await expect(panel(page).getByText(words.closed.hosts_only)).toBeVisible();
    await take.at("slow", 3.7);
    await tap(other, button(other, "Back"));
    await take.at("slow", 4.2);
    await hold(other, lineOf(other, "Buy my notes"));
    await take.at("slow", 6.1);
    await tap(other, item(other, words.message.remove));
    await take.at("slow", 7.1);
    await tap(other, other.getByRole("button", { name: words.confirm.remove, exact: true }).last());
    await expect(panel(page).getByText(words.message.removed)).toBeVisible();
    await take.end();
  });

  test("change", async ({ page, next }) => {
    const take = new Take("change");
    const server = people();
    before(server);
    seen(server, "ana", "ben");
    const other = await two(page, next, server, "ben");
    await take.begin({ left: page, right: other });
    await take.at("moved", 0.6);
    server.changeRoom({ moved: { starts_at: new Date(Date.parse(EVENT.occurrences[0]!.dtstart_utc) - 2 * 3600_000).toISOString(), location: "DC 1350" } });
    await take.at("moved", 2.3);
    server.changeRoom({ moved: null, cancelled: true });
    await expect(panel(page).getByText(words.notice.cancelled)).toBeVisible();
    await take.at("over", 0.5);
    server.changeRoom({ cancelled: false, over: true });
    await expect(panel(page).getByText(words.closed.over)).toBeVisible();
    await take.at("over", 2.2);
    await tap(other, button(other, words.settings.title));
    await take.end();
  });

  test("wide, the phone", async ({ page, next }) => {
    const take = new Take("wide");
    const server = people();
    before(server);
    seen(server, "omar");
    await put(page, next, await server.open(), { as: "omar", theme: "light", language: "ar" });
    await page.goto(EVENT_PAGE);
    await openIt(page);
    await page.waitForTimeout(500);
    await take.begin({ right: page });
    await take.at("laptop", 2.5);
    server.write("ben", "Is anyone bringing a friend?");
    await take.end();
  });

  test("size", async ({ page }) => {
    await page.goto(`${EVENT_PAGE.split("/events")[0]}/healthz`);
    const session = await page.context().newCDPSession(page);
    const measure = async (name: string) => {
      const shot = new Promise<Buffer>((resolve) => session.once("Page.screencastFrame", ({ data }) => resolve(Buffer.from(data, "base64"))));
      await session.send("Page.startScreencast", { format: "png" });
      const png = await shot;
      await session.send("Page.stopScreencast");
      console.log(`SIZE ${name}: ${png.readUInt32BE(16)}x${png.readUInt32BE(20)}`);
    };
    await measure("as started");
    await session.send("Emulation.setDeviceMetricsOverride", { width: 390, height: 844, deviceScaleFactor: 2, mobile: true, scale: 2 });
    await measure("scaled");
  });

  for (const [side, set] of [["left", {}], ["right", { as: "ben", isPreview: false }]] as const) {
    test(`only, ${side}`, async ({ page, next }) => {
      const take = new Take("only");
      const server = people();
      before(server);
      await put(page, next, await server.open(), set);
      await showTouches(page);
      await page.goto(EVENT_PAGE);
      await expect(page.getByRole("heading", { name: EVENT.title }).first()).toBeVisible();
      await page.waitForLoadState("networkidle");
      if (side === "right") await expect(card(page)).toHaveCount(0);
      await take.begin({ [side]: page });
      await take.at("you", 1.2);
      // The chat is under it on the page that has one.
      await bring(page.getByRole("button", { name: "Going", exact: true }));
      await take.at("end", 1.9);
      if (side === "left") await tap(page, card(page).getByRole("button").last());
      await take.end();
    });
  }
});

test.describe("laptop", () => {
  test.use({ viewport: { width: 1120, height: 720 }, deviceScaleFactor: 2 });

  test("wide, the laptop", async ({ page, next }) => {
    const take = new Take("wide");
    const server = people();
    before(server);
    seen(server, "ben");
    await put(page, next, await server.open(), { as: "ben", theme: "light" });
    await page.goto(EVENT_PAGE);
    await openIt(page);
    await page.waitForTimeout(500);
    await take.begin({ left: page });
    await take.at("laptop", 0.5);
    await box(page).focus();
    await type(page, "Is anyone bringing a friend?", 1.9);
    await take.at("laptop", 2.5);
    await page.keyboard.press("Enter");
    await take.end();
  });
});
