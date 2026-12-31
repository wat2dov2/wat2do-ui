import type { Page } from "@playwright/test";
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
import { mockApi } from "./api-fixture";
import { POSITIONS, makeEvent } from "./campus-fixture";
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
/** Their posts do not say who may come. */
const UNKNOWN = Array.from({ length: 6 }, (_, index) =>
  career(1201 + index, "Firm Tour and Networking", { school: "mcgill", topics: ["law", "networking"], companies: ["Osler"], company_role: "hosts" }));

export const CAREER_EVENTS = [...OWN_CAMPUS, ...REACHABLE, ...UNKNOWN];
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

type Listed = Pick<CareerEvent, "topics" | "exam" | "online" | "open_to" | "school">;
/** Quant is in finance too, the MCAT in medicine and the LSAT in law, as the server lists them. */
const WIDER: Record<string, string> = { quant: "finance", mcat: "medicine", lsat: "law" };
const listedUnder = (item: Listed) => {
  const own = [...item.topics, ...(item.exam ? [item.exam] : [])];
  return [...new Set<string>([...own, ...own.flatMap((topic) => WIDER[topic] ?? [])])];
};
const isOpen = (item: Listed) => item.open_to === "everyone" || item.open_to === "any_student";
const whereabouts = (items: readonly Listed[]) => {
  const elsewhere = items.filter((item) => item.school !== "uwaterloo");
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

export class CareerTier {
  /** False: this account is offered nothing, whatever the page thinks. */
  offered = true;
  membership: ApiPremiumMembership | null = null;
  company: ApiPremiumMembership | null = null;
  keys: ApiPremiumApiKey[] = [];
  /** How often the page still asks before Stripe has told the server about a payment. */
  confirmsAfter = 0;
  /** Every request, "POST /premium/checkout", from the browser and the server alike. */
  readonly asked: string[] = [];
  private paying: ApiPremiumPlan | null = null;

  private offer(): ApiPremiumResponse {
    if (this.paying && this.confirmsAfter-- <= 0) {
      if (this.paying === "company") this.company = paidPlan("company");
      else this.membership = paidPlan(this.paying);
      this.paying = null;
    }
    return {
      access: this.membership ? "member" : "none",
      company_access: this.company ? "member" : "none",
      test_mode: true,
      prices: { currency: "cad", month_cents: PRICES.month, term_cents: PRICES.term, term_months: 4, company_month_cents: PRICES.company },
      schools: SCHOOL_DIRECTORY.length,
      counts: {
        events: whereabouts(CAREER_EVENTS),
        events_by_topic: byTopic(CAREER_EVENTS, whereabouts),
        positions: CAREER_POSITIONS.length,
        positions_by_topic: byTopic(CAREER_POSITIONS, (items) => items.length),
        companies: new Set(CAREER_EVENTS.flatMap((event) => event.companies)).size,
      },
      data_limits: { page_size: 100, per_minute: 60, per_month: 50_000 },
    };
  }

  private list(items: readonly (CareerEvent | CareerPosition)[], query: URLSearchParams) {
    const found = items.filter((item) =>
      (!query.has("topic") || listedUnder(item).includes(query.get("topic")!)) &&
      (!query.has("school") || item.school === query.get("school")) &&
      (!query.has("online") || item.online) &&
      (!query.has("open") || isOpen(item)) &&
      (!query.has("q") || item.title.toLowerCase().includes(query.get("q")!.toLowerCase())));
    const page = Number(query.get("page") ?? 1);
    return {
      items: this.membership ? found.slice((page - 1) * PAGE_SIZE, page * PAGE_SIZE) : found.slice(0, FREE_ITEMS),
      total: found.length, page, total_pages: Math.ceil(found.length / PAGE_SIZE), locked: !this.membership,
    };
  }

  private billing(): ApiPremiumBillingResponse {
    const paid = [this.membership, this.company].filter((plan) => plan !== null);
    return {
      membership: this.membership,
      company: this.company,
      card: paid.length > 0 ? { brand: "visa", last4: "4242", exp: "04/30" } : null,
      invoices: paid.flatMap((plan) => [0, -31].map((days) => ({
        date: inDays(days), plan: plan.plan, amount_cents: plan.price_cents, refunded_cents: 0, currency: plan.currency, status: "paid" as const, url: "https://invoice.stripe.com/i/example",
      }))),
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
    this.asked.push(`${request.method} ${path}`);
    // Without a sign-in there is nothing to see either, whoever asks.
    if (!this.offered || !request.headers.has("authorization")) return { status: 404, json: { detail: "Not found" } };
    const site = request.headers.get("origin") ?? "http://127.0.0.1:3000";
    switch (`${request.method} ${path}`) {
      case "GET /premium": return { json: this.offer() };
      case "GET /premium/events": return { json: this.list(CAREER_EVENTS, url.searchParams) };
      case "GET /premium/positions": return { json: this.list(CAREER_POSITIONS, url.searchParams) };
      case "GET /premium/data-sample": return { json: SAMPLE };
      // Stripe's own pages are left out: the browser comes straight back, as after paying.
      case "POST /premium/checkout": {
        this.paying = ((await request.json()) as { plan: ApiPremiumPlan }).plan;
        return { json: { url: `${site}${this.paying === "company" ? "/next/data" : "/next"}?joined=1` } };
      }
      case "POST /premium/billing/portal": return { json: { url: `${site}/profile?tab=billing` } };
      case "GET /premium/billing": return { json: this.billing() };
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
