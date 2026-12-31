import { expect, test, type Page } from "@playwright/test";
import type { NextFixture } from "next/experimental/testmode/playwright.js";
import type { CareerEvent, CareerPosition } from "../src/features/premium/api/premium.api";
import type {
  ApiCareerDataEvent,
  ApiPremiumApiKey,
  ApiPremiumBillingResponse,
  ApiPremiumMembership,
  ApiPremiumPlan,
  ApiPremiumResponse,
} from "../src/shared/generated";
import english from "../src/features/premium/locales/en.json" with { type: "json" };
import { ROUTES } from "../src/shared/constants/routes";
import { STORAGE_KEYS } from "../src/shared/constants/storageKeys";
import { mockApi } from "./api-fixture";
import {
  EVENTS, EXECUTIVE, POSITIONS, VIEWPORTS, cacheSignIn, expectNothingCutOff, installMocks, makeEvent, openGates, settle, type Gate, type Visitor,
} from "./campus-fixture";
import { SCHOOL_DIRECTORY } from "./school-directory-fixture";

/*
 * The career tier's server for one account, as the contract with the API has
 * it: who has joined, the lists, billing and the company's keys.
 */

const PAGE_SIZE = 20;
const FREE_ITEMS = 3;
const DAY_MS = 86_400_000;
const inDays = (days: number) => new Date(Date.now() + days * DAY_MS).toISOString();
/** An evening in Toronto, `days` from now: "5:30 PM" for hour 22.5. */
const evening = (days: number, utcHour: number) =>
  new Date(Date.parse(inDays(days).slice(0, 10)) + utcHour * 3_600_000).toISOString().replace(".000", "");

type Labels = Pick<CareerEvent, "school" | "topics" | "exam" | "online" | "open_to" | "companies" | "company_role">;

const career = (id: number, title: string, labels: Partial<Labels>) => ({
  ...makeEvent(id - 1),
  id,
  title,
  occurrences: [{ id: id * 10, event_id: id, dtstart_utc: evening(1 + (id % 100), 21 + (id % 3) / 2), dtend_utc: evening(1 + (id % 100), 23 + (id % 2) / 2) }],
  // A drawn title is only for the featured row.
  title_svg: null,
  topics: ["networking"],
  exam: null,
  online: false,
  open_to: "unknown",
  companies: [],
  company_role: null,
  ...labels,
}) as unknown as CareerEvent;

/** Twelve on the visitor's own campus, as few as Waterloo has in a quiet week. */
const OWN_CAMPUS = [
  career(1001, "Coffee Chats with Software Interns", { topics: ["tech", "networking"], companies: ["Shopify", "Cohere", "Wealthsimple"], company_role: "attends" }),
  career(1002, "Case Competition Info Night", { topics: ["consulting"], companies: ["Deloitte"], company_role: "sponsors" }),
  career(1003, "Resume Review with Industry Mentors", { topics: ["resume_interview"], online: true, open_to: "own_school" }),
  career(1004, "Getting Into Medical School", { topics: ["medicine"] }),
  ...Array.from({ length: 8 }, (_, index) => career(1005 + index, "Meet the Recruiters", { topics: ["networking"], companies: index % 2 ? ["EY"] : [] })),
];
/** What a student of another school can really go to. */
const REACHABLE = [
  career(1101, "Virtual Career Fair", { school: "columbia", topics: ["general_career"], online: true, open_to: "everyone" }),
  career(1102, "Winter Hackathon", { school: "ubc", topics: ["tech", "hackathon"], open_to: "any_student", companies: ["Google"], company_role: "sponsors" }),
  career(1103, "LSAT Study Hour", { school: "mcgill", topics: ["law"], exam: "lsat", online: true }),
  ...Array.from({ length: 5 }, (_, index) => career(1104 + index, "Pitch Competition", { school: "cornell", topics: ["finance"], open_to: "everyone" })),
];
/** Enough for a field to be worth an answer of its own; medicine has one event in all, and gets none. */
const ONLINE = [
  ...Array.from({ length: 6 }, (_, index) => career(1301 + index, "Build Your First App", { school: "ubc", topics: ["tech"], online: true, open_to: "everyone", companies: index % 2 ? ["Microsoft"] : [], company_role: index % 2 ? "hosts" : null })),
  ...Array.from({ length: 5 }, (_, index) => career(1311 + index, "Consulting 101", { school: "mcgill", topics: ["consulting"], online: true })),
  ...Array.from({ length: 5 }, (_, index) => career(1321 + index, "Engineering Design Night", { school: "cornell", topics: ["engineering"], open_to: "any_student" })),
];
/** Their posts do not say who may come. */
const UNKNOWN = Array.from({ length: 6 }, (_, index) =>
  career(1201 + index, "Firm Tour and Networking", { school: "mcgill", topics: ["law", "networking"], companies: ["Osler"], company_role: "hosts" }));

export const CAREER_EVENTS = [...OWN_CAMPUS, ...REACHABLE, ...ONLINE, ...UNKNOWN];
export const CAREER_POSITIONS = POSITIONS.slice(0, 5).map((position, index) => ({
  ...position,
  school: index < 3 ? "uwaterloo" : "ubc",
  // What its text says, and one post that says nothing.
  closes_on: index === 4 ? null : inDays(2 + index * 3).slice(0, 10),
  topics: ["consulting"],
  exam: null, online: false, open_to: "unknown", companies: [], company_role: null,
})) as unknown as CareerPosition[];

const SAMPLE: ApiCareerDataEvent = {
  id: 1102, title: "Winter Hackathon", dates: [{ starts_at: evening(17, 17), ends_at: evening(18, 22) }], timezone: "America/Vancouver",
  place: "UBC Life Building", school: { slug: "ubc", name: "University of British Columbia" }, club: "Hackers of UBC",
  topics: ["tech", "hackathon"], exam: null, online: false, open_to: "any_student", companies: ["Google"], company_role: "sponsors",
  url: "https://ubc.wat2do.io/events/1102", source_url: "https://www.instagram.com/p/example/", updated_at: evening(-3, 15),
};

const FOR_ANYBODY = new Set(["GET /premium", "GET /premium/events", "GET /premium/positions", "GET /premium/data-sample", "POST /premium/visits"]);

type Listed = Pick<CareerEvent, "topics" | "exam" | "online" | "open_to" | "school">;
/** Quant is in finance too, the MCAT in medicine and the LSAT in law, as the server lists them. */
const WIDER: Record<string, string> = { quant: "finance", mcat: "medicine", lsat: "law" };
const listedUnder = (item: Listed) => {
  const own = [...item.topics, ...(item.exam ? [item.exam] : [])];
  return [...new Set<string>([...own, ...own.flatMap((topic) => WIDER[topic] ?? [])])];
};
const isOpen = (item: Listed) => item.open_to === "everyone" || item.open_to === "any_student";
const whereabouts = (ownSchool: string | null) => (items: readonly Listed[]) => {
  const elsewhere = items.filter((item) => item.school !== ownSchool);
  return {
    total: items.length,
    at_school: items.length - elsewhere.length,
    online: elsewhere.filter((item) => item.online).length,
    open: elsewhere.filter((item) => !item.online && isOpen(item)).length,
  };
};
const byTopic = <T>(items: readonly Listed[], count: (items: readonly Listed[]) => T) =>
  Object.fromEntries(
    [...new Set(items.flatMap(listedUnder))].map((topic) => [topic, count(items.filter((item) => listedUnder(item).includes(topic)))]),
  );

const PRICES = { month: 500, term: 1200, company: 9900 } as const;
export const paidPlan = (plan: ApiPremiumPlan, more: Partial<ApiPremiumMembership> = {}): ApiPremiumMembership => ({
  plan, status: "active", renews_at: inDays(31), ends_at: null, pay_by: null, price_cents: PRICES[plan], currency: "cad", ...more,
});

type Invoice = ApiPremiumBillingResponse["invoices"][number];
export const payment = (days: number, plan: ApiPremiumPlan, more: Partial<Invoice> = {}): Invoice => ({
  date: inDays(days), plan, amount_cents: PRICES[plan], refunded_cents: 0, currency: "cad", status: "paid", url: "https://invoice.stripe.com/i/example", ...more,
});
const VISA = { brand: "visa", last4: "4242", exp: "12/34" };

export class CareerTier {
  /** False: this account is offered nothing, whatever the page thinks. */
  offered = true;
  /** `open` in `premium.json`: somebody signed out is offered it too. */
  open = false;
  /** The account's school; somebody signed out has none either. */
  school: string | null = "uwaterloo";
  membership: ApiPremiumMembership | null = null;
  company: ApiPremiumMembership | null = null;
  keys: ApiPremiumApiKey[] = [];
  card: ApiPremiumBillingResponse["card"] = VISA;
  /** The payments so far; without them, what the plans cost this month and the one before. */
  invoices: Invoice[] | null = null;
  /** How often the page still asks before Stripe has told the server about a payment. */
  confirmsAfter = 0;
  /** Stripe's page is left without paying. */
  leavesUnpaid = false;
  /** These answer with an error of the server, "GET /premium". */
  broken: string[] = [];
  /** The sign-in has run out: the next request is told so once, and the page renews it. */
  signInRanOut = false;
  /** Holds Billing's answer until it opens. */
  billingGate: Gate | null = null;
  /** Every request, "POST /premium/checkout", from the browser and the server alike. */
  readonly asked: string[] = [];
  /** The links counted, and what each checkout was asked for. */
  readonly visits: string[] = [];
  readonly checkouts: { plan: ApiPremiumPlan; from?: string | null }[] = [];
  private paying: ApiPremiumPlan | null = null;

  /** What the account's own record says of it (`/users/me`). */
  readonly plans = () => ({
    premium_member: this.membership !== null && this.membership.status !== "canceled",
    premium_billing: this.membership !== null || this.company !== null,
  });

  private get isMember() {
    // A plan whose late payment is long over opens nothing any more.
    return this.membership !== null && (this.membership.status === "active" || (this.membership.status === "past_due" && this.membership.pay_by !== null));
  }

  private offer(signedIn: boolean): ApiPremiumResponse {
    const places = whereabouts(signedIn ? this.school : null);
    if (this.paying && this.confirmsAfter-- <= 0) {
      if (this.paying === "company") this.company = paidPlan("company");
      else this.membership = paidPlan(this.paying);
      this.paying = null;
    }
    return {
      access: signedIn && this.isMember ? "member" : "none",
      company_access: this.company?.status === "active" ? "member" : "none",
      test_mode: true,
      prices: { currency: "cad", month_cents: PRICES.month, term_cents: PRICES.term, term_months: 4, company_month_cents: PRICES.company },
      schools: SCHOOL_DIRECTORY.length,
      counts: {
        events: places(CAREER_EVENTS),
        events_by_topic: byTopic(CAREER_EVENTS, places),
        positions: CAREER_POSITIONS.length,
        positions_by_topic: byTopic(CAREER_POSITIONS, (items) => items.length),
        companies: new Set(CAREER_EVENTS.flatMap((event) => event.companies)).size,
      },
      data_limits: { page_size: 100, per_minute: 60, per_month: 50_000 },
    };
  }

  private list(items: readonly (CareerEvent | CareerPosition)[], query: URLSearchParams, signedIn: boolean) {
    const locked = !signedIn || !this.isMember;
    const found = items.filter((item) =>
      (!query.has("topic") || listedUnder(item).includes(query.get("topic")!)) &&
      (!query.has("school") || item.school === query.get("school")) &&
      (!query.has("online") || item.online) &&
      (!query.has("open") || isOpen(item)) &&
      (!query.has("q") || item.title.toLowerCase().includes(query.get("q")!.toLowerCase())));
    const page = Number(query.get("page") ?? 1);
    return {
      items: locked ? found.slice(0, FREE_ITEMS) : found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE),
      total: found.length, page, total_pages: Math.ceil(found.length / PAGE_SIZE), locked,
    };
  }

  private billing(): ApiPremiumBillingResponse {
    const plans = [this.membership, this.company].filter((plan) => plan !== null);
    return {
      membership: this.membership,
      company: this.company,
      card: plans.length > 0 ? this.card : null,
      invoices: this.invoices ?? plans.flatMap(({ plan }) => [payment(0, plan), payment(-31, plan)]),
    };
  }

  private change(plan: ApiPremiumPlan, more: (now: ApiPremiumMembership) => Partial<ApiPremiumMembership>) {
    const slot = plan === "company" ? "company" : "membership";
    const now = this[slot]!;
    this[slot] = { ...now, ...more(now) };
    return this.billing();
  }

  async answer(request: Request): Promise<{ status?: number; json?: unknown }> {
    const url = new URL(request.url);
    const path = url.pathname.replace(/^\/api/, "");
    const asks = `${request.method} ${path}`;
    this.asked.push(asks);
    const signedIn = request.headers.has("authorization");
    if (!this.offered || (!signedIn && !this.open)) return { status: 404, json: { detail: "Not found" } };
    if (this.broken.includes(asks)) return { status: 500, json: { detail: "Broken" } };
    if (signedIn && this.signInRanOut) {
      this.signInRanOut = false;
      return { status: 401, json: { detail: "Invalid or expired token" } };
    }
    if (!signedIn && !FOR_ANYBODY.has(asks)) return { status: 401, json: { detail: "Not authenticated" } };
    const site = request.headers.get("origin") ?? "http://127.0.0.1:3000";
    switch (asks) {
      case "GET /premium": return { json: this.offer(signedIn) };
      case "GET /premium/events": return { json: this.list(CAREER_EVENTS, url.searchParams, signedIn) };
      case "GET /premium/positions": return { json: this.list(CAREER_POSITIONS, url.searchParams, signedIn) };
      case "GET /premium/data-sample": return { json: SAMPLE };
      // Stripe's own pages are left out: the browser comes straight back, as after paying.
      case "POST /premium/checkout": {
        const checkout = (await request.json()) as (typeof this.checkouts)[number];
        this.checkouts.push(checkout);
        if (!this.leavesUnpaid) this.paying = checkout.plan;
        return { json: { url: `${site}${checkout.plan === "company" ? "/data" : PAGE}?${this.leavesUnpaid ? "unpaid" : "joined"}=1` } };
      }
      case "POST /premium/visits":
        this.visits.push(((await request.json()) as { from: string }).from);
        return { status: 204 };
      case "POST /premium/billing/portal": return { json: { url: `${site}/profile?tab=billing` } };
      case "GET /premium/billing":
        await this.billingGate?.opened;
        return { json: this.billing() };
      case "POST /premium/billing/cancel":
        return { json: this.change((await request.json() as { plan: ApiPremiumPlan }).plan, (now) => ({ renews_at: null, ends_at: now.renews_at })) };
      case "POST /premium/billing/resume":
        return { json: this.change((await request.json() as { plan: ApiPremiumPlan }).plan, (now) => ({ renews_at: now.ends_at, ends_at: null })) };
      case "GET /premium/api-keys": return { json: this.keys };
      case "POST /premium/api-keys": {
        const key = { id: `key-${this.keys.length + 1}`, last4: "a81d", created_at: inDays(0), requests_this_month: 0 };
        this.keys = [key, ...this.keys];
        return { status: 201, json: { ...key, key: "w2d_7pQx2mVd9sKr4TzaLw8Yc3Hn6BfEa81d" } };
      }
      default: {
        const id = /^\/premium\/api-keys\/(.+)$/.exec(path)?.[1];
        if (request.method !== "DELETE" || !id) return { status: 404, json: { detail: "Not mocked" } };
        this.keys = this.keys.filter((key) => key.id !== id);
        return { status: 204 };
      }
    }
  }

  /** Answers the page before the campus's own fixture, which takes the rest. */
  async install(page: Page, next: NextFixture) {
    // Any school's event has its details on the public route.
    const opened = (url: URL) => CAREER_EVENTS.find((event) => url.pathname === `/api/events/${event.id}`);
    await mockApi(page, next, (url) => opened(url) !== undefined, (request) => ({ json: opened(new URL(request.url)) }));
    await mockApi(page, next, (url) => /^\/api\/premium(\/|$)/.test(url.pathname), (request) => this.answer(request));
  }
}

/** Its name, its address and what it asks, from where the site has them. */
export const NAME = english.premium.name;
export const PAGE = ROUTES.PREMIUM;
export const QUESTION = english.premium.question.title;
/** What nobody else may read while it is closed. */
export const TRACES = new RegExp([NAME, english.premium.data.name, QUESTION.replace("?", "")].join("|"));

export const BASE = "http://127.0.0.1:3000";
export const BILLING = `${BASE}/profile?tab=billing`;
export const STUDENT: Visitor = { ...EXECUTIVE, name: "Alex Chen" };
const CAMPUS = { slug: "uwaterloo", name: "University of Waterloo", timezone: "America/Toronto" };

/** Every page is looked at on a phone and on a laptop, in both themes. */
export const LOOKS = Object.entries({ mobile: { ...VIEWPORTS.mobile, width: 360 }, desktop: { width: 1280, height: 800 } })
  .flatMap(([size, viewport]) => (["light", "dark"] as const).map((theme) => ({ size, viewport, theme })));

export const wearTheme = (page: Page, theme: "light" | "dark") =>
  page.context().addCookies([{ name: STORAGE_KEYS.THEME, value: theme, url: BASE }]);

/** The site for this visitor, or for nobody in particular, with the career tier behind it. */
export async function visit(page: Page, next: NextFixture, visitor: Visitor | null, tier: CareerTier) {
  const person = visitor && { ...visitor, careerPlans: tier.plans };
  if (person) await cacheSignIn(page, person);
  await installMocks(page, next, openGates(), () => false, {
    visitor: person ?? undefined,
    directory: SCHOOL_DIRECTORY,
    campus: { ...CAMPUS, events: EVENTS.map((event) => ({ ...event, employers_on_campus: event.id % 6 === 0 })) },
  });
  await tier.install(page, next);
}

/** A picture of the screen, kept with the run to be looked at. */
export async function picture(page: Page, name: string) {
  await settle(page);
  await expectNothingCutOff(page);
  await page.screenshot({ path: test.info().outputPath(`${name}.png`) });
}

/** The whole page in one picture: the screen is made as tall as what it scrolls through. */
export async function wholePage(page: Page, name: string) {
  const { width, height } = page.viewportSize()!;
  const more = await page.locator(".main-content-grid").evaluate((scroller) => scroller.scrollHeight - scroller.clientHeight);
  await page.setViewportSize({ width, height: height + more });
  await picture(page, name);
  await page.setViewportSize({ width, height });
}

export const answer = (page: Page, name: string) => page.getByRole("radio", { name, exact: true });
export const countHeading = (page: Page) => page.locator("[data-skeleton-key=count-heading]:visible");
/** How many events of the chosen field somebody who has not joined can go to. */
export const fieldCount = (page: Page) => page.locator("[data-slot=field-count]:visible");
export const cards = (page: Page) => page.getByRole("listitem").filter({ has: page.locator("[data-slot=event-card-note]") });
/** The tier's link in the bar, or in a phone's menu once that is open. */
export const tierLink = (page: Page) => page.getByRole("banner").or(page.getByRole("dialog")).getByRole("link", { name: NAME, exact: true });
export const openMenu = (page: Page, size: string) =>
  size === "mobile" ? page.getByRole("button", { name: "Open navigation menu" }).click() : Promise.resolve();

export async function expectNoIndex(page: Page) {
  await expect(page.locator("meta[name=robots]").first()).toHaveAttribute("content", /noindex/);
}
