import { expect, test } from "@playwright/test";
import { readFileSync } from "node:fs";
import { runInNewContext } from "node:vm";
import ts from "typescript";
import { typedFieldsRead, withCompletedSourceLink } from "../src/features/events/lib/typedFields";
import type { EventFormData } from "../src/shared/types";
import * as currency from "../src/shared/utils/currency";
import * as url from "../src/shared/utils/url";

const { readPrice } = currency;
const { completeLink } = url;

test.describe("a link typed the way people type it", () => {
  test("one without https is completed, and spaces around it go", () => {
    expect(completeLink("instagram.com/p/abc")).toEqual({ url: "https://instagram.com/p/abc", addedHttps: true });
    expect(completeLink("  www.uwaterloo.ca/clubs?id=7#top \n")).toEqual({
      url: "https://www.uwaterloo.ca/clubs?id=7#top", addedHttps: true,
    });
    expect(completeLink("//example.com/role")).toEqual({ url: "https://example.com/role", addedHttps: true });
    expect(completeLink(" http://example.com/role ")).toEqual({ url: "http://example.com/role", addedHttps: false });
  });

  test("an Instagram link loses its tracker, and no other link loses anything", () => {
    expect(completeLink("https://www.instagram.com/p/abc/?igsh=MzRlODBiNWFlZA==")?.url).toBe("https://www.instagram.com/p/abc/");
    expect(completeLink("Instagram.com/reel/abc?utm_source=ig_web#x")?.url).toBe("https://Instagram.com/reel/abc");
    // Instagram's redirect carries the real address in its query, and a lookalike is not Instagram.
    for (const kept of ["https://l.instagram.com/?u=https%3A%2F%2Fexample.com", "https://notinstagram.com/p/abc?igsh=1"]) {
      expect(completeLink(kept)?.url).toBe(kept);
    }
  });

  test("an empty box stays empty, and what is not a web page is not a link", () => {
    expect(completeLink("   ")).toEqual({ url: "", addedHttps: false });
    for (const text of [
      "see our page", "instagram", "@uwchess", "club@example.com", "mailto:club@example.com", "javascript:alert(1)",
      "javascript://example.com/%0aalert(1)", "data:text/html,hi", "ftp://example.com/a", "https://", "https://role", "12.50",
    ]) {
      expect(completeLink(text), text).toBeNull();
    }
  });
});

test.describe("a price typed the way people type it", () => {
  test("dollar signs, words and decimal commas are read as they are meant", () => {
    for (const [typed, price] of [
      ["5", 5], ["$5", 5], [" $ 5 ", 5], ["5$", 5], ["5 $", 5], ["5 dollars", 5], ["1 dollar", 1], ["5 bucks", 5],
      ["$5.", 5], ["$5 CAD", 5], ["CAD 5", 5], ["CA$5", 5], ["CAD $5", 5], ["US$5.00", 5], ["05", 5],
      ["12,50", 12.5], ["12.5", 12.5], ["12,50 $", 12.5], [".50", 0.5],
      ["1,000", 1000], ["$1,234.50", 1234.5], ["1 234,50 $", 1234.5], ["1\u202f234", 1234],
    ] as const) {
      expect(readPrice(typed), typed).toBe(price);
    }
  });

  test("an empty box and the word free, in English or the reader's language, are free", () => {
    for (const typed of ["", "  ", "0", "$0", "free", "Free!", "FREE"]) expect(readPrice(typed), typed).toBe(0);
    expect(readPrice("Gratuit", "Gratuit")).toBe(0);
    expect(readPrice("免费", "免费")).toBe(0);
  });

  test("what cannot be read is never taken for free or for part of itself", () => {
    for (const typed of ["$", "abc", "-5", "5-10", "$5 members, $10 others", "5 or 10", "12.345", "1,00,0", "5 each", "free for members", "gratuit"]) {
      expect(readPrice(typed), typed).toBeNaN();
    }
  });
});

test.describe("saving the event form", () => {
  const form = (overrides: Partial<EventFormData> = {}) =>
    ({ source_url: null, price: 0, tickets: { enabled: false, releases: [] }, ...overrides }) as EventFormData;

  test("the link is completed, but the one the event was saved with is left alone", () => {
    expect(withCompletedSourceLink(form({ source_url: "instagram.com/p/abc" })).source_url).toBe("https://instagram.com/p/abc");
    expect(withCompletedSourceLink(form({ source_url: "  " })).source_url).toBeNull();
    const saved = form({ source_url: "https://www.instagram.com/p/abc/?img_index=2" });
    expect(withCompletedSourceLink(saved, saved)).toBe(saved);
    const untouched = form();
    expect(withCompletedSourceLink(untouched)).toBe(untouched);
  });

  test("a link or price nobody understood stops the save, unless tickets set the price", () => {
    expect(typedFieldsRead(form())).toBe(true);
    expect(typedFieldsRead(form({ source_url: "instagram.com/p/abc", price: 5 }))).toBe(true);
    expect(typedFieldsRead(form({ source_url: "our page" }))).toBe(false);
    expect(typedFieldsRead(form({ price: NaN }))).toBe(false);
    expect(typedFieldsRead(form({ price: NaN, tickets: { enabled: true, releases: [] } }))).toBe(true);
  });
});

type Box = {
  value: string; error?: string; touched: boolean; note: string;
  onChange: (text: string) => void; onBlur: () => void;
};

/** One of the typed fields in a form that holds its value, with React's state kept between draws. */
function field<Value>(name: "FormLinkInput" | "FormPriceInput", initial: Value, props: object = {}) {
  const source = readFileSync(new URL("../src/shared/ui/typed-field.tsx", import.meta.url), "utf8");
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { target: ts.ScriptTarget.ES2023, module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const slots: unknown[] = [];
  let index = 0;
  const jsx = (_type: unknown, given: Box) => given;
  const modules: Record<string, unknown> = {
    react: {
      useState: (first: unknown) => {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = first;
        return [slots[slot], (next: unknown) => { slots[slot] = next; }];
      },
    },
    "react/jsx-runtime": { jsx, jsxs: jsx },
    "react-i18next": { useTranslation: () => ({ t: (key: string) => (key === "common.free" ? "Free" : key) }) },
    "@/shared/ui/form-field": { FormInput: "FormInput" },
    "@/shared/utils/currency": currency,
    "@/shared/utils/url": url,
  };
  const exports: Record<string, (props: object) => Box> = {};
  runInNewContext(outputText, { exports, require: (id: string) => modules[id] });
  const held = { value: initial };
  const box = (): Box => {
    index = 0;
    return exports[name]({ ...props, value: held.value, onChange: (value: Value) => { held.value = value; } });
  };
  const type = (text: string) => box().onChange(text);
  const says = () => { const { error, touched, note } = box(); return touched && error ? error : note; };
  return { held, box, type, says, leave: () => box().onBlur() };
}

test("leaving the link box completes the link and says so, until it is typed in again", () => {
  const link = field("FormLinkInput", "", { required: true });
  link.leave();
  expect(link.says()).toBe("");
  link.type(" instagram.com/p/abc?igsh=1 ");
  expect(link.says()).toBe("");
  link.leave();
  expect(link.held.value).toBe("https://instagram.com/p/abc");
  expect(link.says()).toBe("forms.linkHttpsAdded");
  link.type("our page");
  expect(link.says()).toBe("");
  link.leave();
  expect(link.held.value).toBe("our page");
  expect(link.says()).toBe("forms.linkNeeded");
});

test("a link box says a submit completed it, and never brings back a link the form replaced", () => {
  const link = field("FormLinkInput", "https://www.instagram.com/p/saved/?img_index=2");
  link.leave();
  expect(link.held.value).toBe("https://www.instagram.com/p/saved/?img_index=2");
  link.type("example.com/role");
  link.held.value = "https://example.com/role";
  expect(link.says()).toBe("forms.linkHttpsAdded");
  link.held.value = "";
  link.leave();
  expect(link.held.value).toBe("");
});

test("a required link box that was sent empty says what it needs", () => {
  const { says } = field("FormLinkInput", "", { required: true, touched: true });
  expect(says()).toBe("forms.linkNeeded");
  expect(field("FormLinkInput", "", { touched: true }).says()).toBe("");
});

test("the price box shows the price it read, and keeps what it could not read", () => {
  const price = field("FormPriceInput", 0);
  expect(price.box().value).toBe("");
  price.type("12,50 dollars");
  expect(price.held.value).toBe(12.5);
  expect(price.box().value).toBe("12,50 dollars");
  price.leave();
  expect(price.box().value).toBe("12.50");
  price.type("ask us");
  expect(price.held.value).toBeNaN();
  expect(price.says()).toBe("");
  price.leave();
  expect(price.box().value).toBe("ask us");
  expect(price.says()).toBe("forms.priceUnreadable");
  price.type("free");
  price.leave();
  expect(price.held.value).toBe(0);
  expect(price.box().value).toBe("free");
  // A poster read into the form sets the box too.
  price.held.value = 20;
  expect(price.box().value).toBe("20");
});
