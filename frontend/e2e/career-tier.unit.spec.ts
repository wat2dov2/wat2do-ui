import { expect, test } from "@playwright/test";
import type { TFunction } from "i18next";
import type { CareerPosition } from "../src/features/premium/api/premium.api";
import { careerBadges, careerPosition, companyLine } from "../src/features/premium/lib/careerCard";
import { topicsWithCounts } from "../src/features/premium/lib/careerTopics";
import { readableJson, splitJsonLine } from "../src/features/premium/lib/jsonText";
import { cardBrand, firstName, planPhrase, termPricePerMonth } from "../src/features/premium/lib/premiumFormat";

const t = ((key: string, values?: Record<string, string>) =>
  values ? `${key}(${Object.values(values).join("|")})` : key) as unknown as TFunction;
const PRICES = { currency: "cad", month_cents: 500, term_cents: 1200, company_month_cents: 9900 } as const;

test("a field gets a chip only while it has something, tech first and whatever the server does not know yet left out", () => {
  expect(topicsWithCounts({ networking: 251, lsat: 1, mcat: 0, tech: 81, astrology: 4 })).toEqual([
    { topic: "tech", count: 81 },
    { topic: "networking", count: 251 },
    { topic: "lsat", count: 1 },
  ]);
  expect(topicsWithCounts({})).toEqual([]);
});

test("a card says who can come, and never takes a post that does not say so for an open one", () => {
  const says = (event: Parameters<typeof careerBadges>[0], ownSchool: string | null = "uwaterloo") =>
    careerBadges(event, ownSchool, t).map((badge) => badge.tooltip);
  expect(says({ school: "ubc", online: true, open_to: "unknown" })).toEqual(["premium.card.online"]);
  expect(says({ school: "ubc", online: false, open_to: "everyone" })).toEqual(["premium.card.open"]);
  expect(says({ school: "ubc", online: false, open_to: "any_student" })).toEqual(["premium.card.open"]);
  expect(says({ school: "ubc", online: false, open_to: "unknown" })).toEqual(["premium.card.ask"]);
  expect(says({ school: "ubc", online: false, open_to: "unknown" }, null)).toEqual(["premium.card.ask"]);
  // At their own school there is nobody to ask, and nothing to say about its own students.
  expect(says({ school: "uwaterloo", online: false, open_to: "unknown" })).toEqual([]);
  expect(says({ school: "uwaterloo", online: false, open_to: "own_school" })).toEqual([]);
});

test("a position closes when its own text says, and keeps its exact time while the two agree", () => {
  const dates = (stored: Partial<CareerPosition>) => {
    const { deadline_date, deadline_at } = careerPosition({ deadline_date: null, deadline_at: null, closes_on: null, ...stored } as CareerPosition);
    return [deadline_date, deadline_at];
  };
  const at = "2027-01-15T23:59:00Z";
  expect(dates({ closes_on: "2027-01-15" })).toEqual(["2027-01-15", null]);
  expect(dates({ closes_on: "2027-01-20", deadline_date: "2027-01-15", deadline_at: at })).toEqual(["2027-01-20", null]);
  expect(dates({ closes_on: "2027-01-15", deadline_date: "2027-01-15", deadline_at: at })).toEqual(["2027-01-15", at]);
  expect(dates({ deadline_date: "2027-01-15", deadline_at: at })).toEqual(["2027-01-15", at]);
  expect(dates({})).toEqual([null, null]);
});

test("companies stand side by side, and a post that names none has an empty line", () => {
  expect(companyLine(["Deloitte", "EY"], "en", t)).toBe("premium.card.with(Deloitte, EY)");
  expect(companyLine(["Deloitte"], "en", t)).toBe("premium.card.with(Deloitte)");
  expect(companyLine([], "en", t)).toBe("");
});

test("prices are said short, each plan by the time it covers", () => {
  expect(planPhrase("month", PRICES, t, "en")).toBe("premium.plans.month($5)");
  expect(planPhrase("term", PRICES, t, "en")).toBe("premium.plans.term($12)");
  expect(planPhrase("company", PRICES, t, "en")).toBe("premium.plans.month($99)");
  expect(termPricePerMonth(PRICES, "en")).toBe("$3");
  expect(termPricePerMonth({ ...PRICES, term_cents: 1500 }, "en")).toBe("$3.75");
});

test("a name tag has a first name or none, and a card its own spelling", () => {
  expect(firstName(" Alex Chen ", "a2chen@uwaterloo.ca")).toBe("Alex");
  expect(firstName("Zoë", null)).toBe("Zoë");
  expect(firstName("  ", "a2chen@uwaterloo.ca")).toBe("a2chen");
  expect(firstName(null, null)).toBeNull();
  expect(cardBrand("visa")).toBe("Visa");
});

test("a record reads with short lists on one line, and each line knows its place", () => {
  const text = readableJson({ topics: ["tech", "hackathon"], companies: [], dates: [{ starts_at: "2027-01-16" }], title: "Pick [one]" });
  expect(text.split("\n")).toEqual([
    "{",
    '  "topics": ["tech", "hackathon"],',
    '  "companies": [],',
    '  "dates": [',
    "    {",
    '      "starts_at": "2027-01-16"',
    "    }",
    "  ],",
    '  "title": "Pick [one]"',
    "}",
  ]);
  expect(splitJsonLine('  "topics": ["tech", "hackathon"],')).toEqual({ indent: 2, name: '"topics": ', rest: '["tech", "hackathon"],' });
  expect(splitJsonLine("    }")).toEqual({ indent: 4, name: "", rest: "}" });
});
